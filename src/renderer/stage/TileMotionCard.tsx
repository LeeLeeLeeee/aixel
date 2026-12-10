import { useEffect, useState } from 'react'
import type { LayerPictureCandidate } from '../../shared/layered/pictureRequests'
import type { StageResult, StageTarget } from '../../shared/stages'
import {
  TILE_MOTION_DIRECTIONS_QUARTER, TILE_MOTION_DIRECTIONS_SQUARE, TILE_MOTION_DIRECTION_LABELS,
  type TileMotion, type TileMotionView
} from '../../shared/tileKinds'

const SIDE_WORDS = { upper: '위', lower: '아래' } as const
const FROM_WORDS: Record<TileMotion['patternFrom'], string> = { material: '재질', codex: 'Codex 요청', drawn: '직접 그림' }
type Tab = 'island' | 'river' | 'mask' | 'compare'
const TABS: [Tab, string][] = [['island', '섬'], ['river', '꺾인 강'], ['mask', '움직이는 곳 겹쳐 보기'], ['compare', '판 비교']]

/** Natural size of a picture, for showing one band of a stacked cut sheet. */
function useImageSize(url: string | null): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    if (!url) return setSize(null)
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = url
  }, [url])
  return size
}

/** Band `k` of a picture stacked `cuts` high, fitted into the fixed preview box. */
function Band({ url, cuts, k, label, style }: { url: string | null; cuts: number; k: number; label: string; style?: React.CSSProperties }) {
  const size = useImageSize(url)
  if (!url || !size) return <span className="motion-empty">{label} 그림이 아직 없습니다</span>
  const band = size.height / cuts
  const at = cuts > 1 ? (k % cuts) / (cuts - 1) * 100 : 0
  return <div role="img" aria-label={label} className="motion-band" style={{
    aspectRatio: `${size.width} / ${band}`, backgroundImage: `url("${url}")`, backgroundSize: `100% ${cuts * 100}%`,
    backgroundPosition: `0 ${at}%`, ...style
  }} />
}

/** The cut shown at `t` ms (contract 2-4). */
function cutAt(durations: number[], t: number): number {
  const total = durations.reduce((a, b) => a + b, 0)
  let left = total ? t % total : 0
  for (const [i, ms] of durations.entries()) {
    if (left < ms) return i
    left -= ms
  }
  return 0
}

export interface TileMotionCardProps {
  target: StageTarget
  view: TileMotionView
  draftHash: string | undefined
  why: string | null
  /** The reason of the edit 되돌리기 takes back (`kindPanel.lastFinishEdit`), or null when there is none. */
  lastEdit: string | null
  edit: (job: (hash: string) => Promise<StageResult>) => void
  onPaint: (part: 'pattern' | 'mask') => void
  setMessage: (message: string | null) => void
}

/** 06 움직임 beside the picture (m41-tile-motion.md 1): the values on the left, the baked preview, the checks in words. */
export function TileMotionCard({ target, view, draftHash, why, lastEdit, edit, onPaint, setMessage }: TileMotionCardProps) {
  const { motion, result } = view
  const [tab, setTab] = useState<Tab>('island')
  const [playing, setPlaying] = useState(true)
  const [slow, setSlow] = useState(false)
  const [t, setT] = useState(0)
  const [fixed, setFixed] = useState<number | null>(null)
  const [opacity, setOpacity] = useState(60)
  const [split, setSplit] = useState(50)
  const [overlay, setOverlay] = useState(false)
  const [loop, setLoop] = useState(String(motion.loopMs))
  const [asking, setAsking] = useState(false)
  const [candidates, setCandidates] = useState<LayerPictureCandidate[] | null>(null)
  useEffect(() => setLoop(String(motion.loopMs)), [motion.loopMs])
  useEffect(() => {
    if (!playing) return
    const start = performance.now() - t
    let frame = 0
    const tick = (now: number) => {
      setT((now - start) / (slow ? 4 : 1))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, slow])
  const k = fixed ?? cutAt(view.durations, t)
  const stale = !!result && !result.fresh
  const save = (next: TileMotion, reason: string) => edit((hash) => window.aixelStages.setTileMotion(target, hash, next, reason))
  const busyWhy = why ?? (!draftHash ? '작업본이 생긴 뒤 고칠 수 있습니다.' : null)
  const material = view.materials[motion.side]
  const directions = view.view === 'quarter' ? TILE_MOTION_DIRECTIONS_QUARTER : TILE_MOTION_DIRECTIONS_SQUARE
  const state = !motion.pattern ? '무늬 없음' : !result || stale ? '다시 굽는 중 · 지금 그림은 지난 값' : '굽기 맞음'
  const loopNumber = Number(loop)
  const loopWhy = !/^\d+$/.test(loop) || loopNumber < 20 * motion.cuts || loopNumber > 10000 * motion.cuts
    ? `${20 * motion.cuts}–${10000 * motion.cuts}ms로 적어 주세요.` : null

  const ask = async () => {
    if (!draftHash) return
    setAsking(true)
    setCandidates(null)
    const answer = await window.aixelStages.requestTileMotionPattern(target, draftHash, '')
    setAsking(false)
    if (!answer.ok) return setMessage(`Codex에서 무늬를 받지 못했습니다: ${answer.error}`)
    setCandidates(answer.candidates)
    if (answer.problems.length) setMessage(answer.problems.join(' '))
  }
  const preview = (() => {
    if (tab === 'island') return <Band url={view.island} cuts={motion.cuts} k={k} label="섬 움직임" />
    if (tab === 'river') return <Band url={view.river} cuts={motion.cuts} k={k} label="꺾인 강 움직임" />
    if (tab === 'mask') {
      return <div className="motion-stack">
        <Band url={view.sheet} cuts={1} k={0} label="첫 컷 조각 시트" />
        <Band url={view.mask} cuts={1} k={0} label="움직이는 곳" style={{ opacity: opacity / 100, position: 'absolute', inset: 0, mixBlendMode: 'screen' }} />
      </div>
    }
    const compare = view.compare
    if (!compare) return <span className="motion-empty">비교할 판이 없습니다</span>
    return <div className="motion-stack">
      <Band url={compare.image} cuts={compare.cuts} k={compare.cuts > 1 ? k : 0} label={compare.label} />
      <Band url={view.island} cuts={motion.cuts} k={k} label="지금 작업본" style={overlay
        ? { opacity: opacity / 100, position: 'absolute', inset: 0 }
        : { position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${split}%)` }} />
      {overlay ? null : <span className="motion-split" style={{ left: `${split}%` }} aria-hidden="true" />}
    </div>
  })()

  return <section className="card kind-card tile-motion-card" aria-label="움직임">
    <div className="motion-head"><h3>움직임</h3><span className="chip">{state}</span></div>
    <p className="hint why-slot">{view.exportNote ?? ''}</p>
    <div className="run-actions">
      <button type="button" className="btn btn-sm" disabled={!!busyWhy || !lastEdit}
        onClick={() => edit((hash) => window.aixelStages.undoFinish(target, hash))}>되돌리기</button>
      <span className="hint">{lastEdit ? `「${lastEdit}」 전으로 돌아갑니다` : '되돌릴 편집이 없습니다'}</span>
    </div>

    <fieldset>
      <legend>움직일 쪽</legend>
      <div className="seg">
        {(['upper', 'lower'] as const).map((side) => <button key={side} type="button" aria-pressed={motion.side === side} disabled={!!busyWhy}
          onClick={() => motion.side !== side && save({ ...motion, side, mask: null }, `움직일 쪽 ${SIDE_WORDS[motion.side]} → ${SIDE_WORDS[side]}`)}>
          {SIDE_WORDS[side]} · {view.sides[side]}</button>)}
      </div>
      <p className="hint">{SIDE_WORDS[motion.side]} 재질 색으로 칠한 픽셀만 흐릅니다. 경계와 외곽선은 멈춥니다.</p>
    </fieldset>

    <fieldset>
      <legend>흐르는 무늬</legend>
      <div className="motion-pattern">
        {view.pattern ? <>
          <img className="motion-tile" src={view.pattern} alt="무늬 한 장" />
          <div className="motion-tiled" role="img" aria-label="무늬 3×3" style={{ backgroundImage: `url("${view.pattern}")` }} />
        </> : <span className="motion-tile motion-empty">무늬 없음</span>}
        <div className="hint">
          <div>출처: {motion.pattern ? FROM_WORDS[motion.patternFrom] : '없음'}{motion.material && material ? ` · 「${material.name}」 ${motion.material.version}판` : ''}</div>
          <div>{view.patternSize} × {view.patternSize}px</div>
          <div>이음새 {result ? `위아래 ${result.patternSeams.vertical} · 좌우 ${result.patternSeams.horizontal}` : '검사 전'}</div>
          {result?.clampedAlpha ? <div>반투명 {result.clampedAlpha}칸을 불투명이나 투명으로 잘랐습니다</div> : null}
        </div>
      </div>
      {material && motion.patternFrom === 'material' && motion.material && material.newest > motion.material.version
        ? <p className="hint">재질 「{material.name}」에 {material.newest}판이 있습니다.</p> : null}
      <div className="run-actions">
        {material ? <button type="button" className="btn btn-sm" disabled={!!busyWhy}
          onClick={() => edit((hash) => window.aixelStages.takeTileMotionMaterial(target, hash))}>
          {motion.patternFrom === 'material' ? '다시 가져오기' : '재질에서 가져오기'}</button> : null}
        <button type="button" className="btn btn-sm" disabled={!!busyWhy || asking} onClick={() => void ask()}>Codex에 무늬 요청</button>
        <button type="button" className="btn btn-sm" disabled={!!busyWhy} onClick={() => onPaint('pattern')}>직접 그리기</button>
      </div>
      <div className="motion-candidates" aria-live="polite">
        {asking ? <span className="hint">Codex 요청 중…</span> : candidates ? candidates.map((candidate) => <figure key={candidate.number}>
          <img className="motion-tile" src={candidate.cuts[0]} alt={`무늬 후보 ${candidate.number}`} />
          <button type="button" className="btn btn-sm" disabled={!!busyWhy} onClick={() => {
            setCandidates(null)
            edit((hash) => window.aixelStages.putTileMotionPattern(target, hash, candidate.cuts[0]))
          }}>후보 {candidate.number} 쓰기</button>
        </figure>) : <span className="hint">{motion.pattern ? '' : '무늬가 없으면 확정할 수 없습니다.'}</span>}
      </div>
    </fieldset>

    <fieldset>
      <legend>흐름</legend>
      <div className="seg motion-directions" role="group" aria-label="흐름 방향">
        {directions.map((direction) => <button key={direction} type="button" aria-pressed={motion.direction === direction} disabled={!!busyWhy}
          title={TILE_MOTION_DIRECTION_LABELS[direction]}
          onClick={() => motion.direction !== direction && save({ ...motion, direction }, `흐름 방향 ${TILE_MOTION_DIRECTION_LABELS[motion.direction]} → ${TILE_MOTION_DIRECTION_LABELS[direction]}`)}>
          {TILE_MOTION_DIRECTION_LABELS[direction].split(' ')[0]}</button>)}
      </div>
      <p className="hint">{TILE_MOTION_DIRECTION_LABELS[motion.direction]}{view.view === 'quarter' ? ' · 쿼터뷰라 무늬를 바닥에 눕혀 깝니다' : ''}</p>
      <div className="seg" role="group" aria-label="컷 수">
        {([4, 8, 16] as const).map((cuts) => <button key={cuts} type="button" aria-pressed={motion.cuts === cuts} disabled={!!busyWhy}
          onClick={() => {
            if (motion.cuts === cuts) return
            const loopMs = Math.min(10000 * cuts, Math.max(20 * cuts, motion.loopMs))
            save({ ...motion, cuts, loopMs }, `컷 수 ${motion.cuts} → ${cuts}`)
          }}>{cuts}컷</button>)}
      </div>
      <label className="motion-loop">한 바퀴
        <input className="input input-sm" aria-label="한 바퀴 시간" value={loop} inputMode="numeric" onChange={(e) => setLoop(e.target.value)}
          onBlur={() => !loopWhy && loopNumber !== motion.loopMs && save({ ...motion, loopMs: loopNumber }, `한 바퀴 ${motion.loopMs}ms → ${loopNumber}ms`)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} disabled={!!busyWhy} />
        ms · 컷마다 {Math.round(motion.loopMs / motion.cuts)}ms
      </label>
      <p className="hint why-slot">{loopWhy ?? '한 바퀴에 칸 하나만큼 흘러 끝 컷 다음이 첫 컷과 이어집니다.'}</p>
    </fieldset>

    <fieldset>
      <legend>미리 보기</legend>
      <div className="seg" role="group" aria-label="미리 보기">
        {TABS.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      <div className="motion-preview">{preview}</div>
      <div className="run-actions">
        <button type="button" className="btn btn-sm" onClick={() => {
          setFixed(null)
          setPlaying(!playing)
        }}>{playing && fixed === null ? '멈춤' : '재생'}</button>
        <button type="button" className="btn btn-sm" aria-pressed={slow} onClick={() => setSlow(!slow)}>느리게</button>
        <button type="button" className="btn btn-sm" onClick={() => { setPlaying(false); setFixed((k - 1 + motion.cuts) % motion.cuts) }}>◀ 컷</button>
        <button type="button" className="btn btn-sm" onClick={() => { setPlaying(false); setFixed((k + 1) % motion.cuts) }}>컷 ▶</button>
        <span className="hint">컷 {k + 1}/{motion.cuts}</span>
      </div>
      <div className="motion-bars">
        {tab === 'compare' ? <div className="seg">
          <button type="button" aria-pressed={!overlay} onClick={() => setOverlay(false)}>밀어 보기</button>
          <button type="button" aria-pressed={overlay} onClick={() => setOverlay(true)}>겹쳐 보기</button>
        </div> : null}
        {tab === 'compare' && !overlay
          ? <label className="hint">가운데 선 <input type="range" min={0} max={100} value={split} aria-label="가운데 선" onChange={(e) => setSplit(Number(e.target.value))} /></label>
          : <label className="hint">진하기 <input type="range" min={0} max={100} value={opacity} aria-label="겹친 그림 진하기"
            disabled={tab !== 'mask' && tab !== 'compare'} onChange={(e) => setOpacity(Number(e.target.value))} /></label>}
      </div>
      <p className="hint why-slot">{tab === 'compare' ? view.compare?.label ?? '' : stale ? '값이 바뀌어 다시 굽는 중입니다. 지금 그림은 지난 값입니다.' : ''}</p>
    </fieldset>

    <fieldset>
      <legend>이음새 검사</legend>
      {result ? <ul className="motion-checks">
        <li>움직임 경계: {result.maskPairs}쌍 중 다른 쌍 {result.maskMismatches.length}</li>
        <li>멈춘 픽셀 경계: {result.stillPairs}쌍 중 다른 쌍 {result.stillMismatches.length} (첫 컷)</li>
        {(['upper', 'lower'] as const).map((side) => result.dropVariants[side].length
          ? <li key={side}>꽉 찬 무늬라 {SIDE_WORDS[side]} 쪽 변형 {result.dropVariants[side].length}개가 순수 조각과 같아졌습니다. 보낼 때 빼고, 비중은 순수 조각에 더합니다.</li> : null)}
      </ul> : <p className="hint">검사 전</p>}
    </fieldset>

    <fieldset>
      <legend>움직이는 곳 (모양)</legend>
      <p className="hint">{SIDE_WORDS[motion.side]} 재질 색으로 처음 모양을 잡습니다. 흰 곳이 흐르고 검은 곳은 멈춥니다.</p>
      <div className="run-actions">
        <button type="button" className="btn btn-sm" disabled={!!busyWhy || !motion.mask} onClick={() => onPaint('mask')}>모양 고치기</button>
        <button type="button" className="btn btn-sm" disabled={!!busyWhy || !motion.mask} onClick={() => save({ ...motion, mask: null }, '움직이는 곳 자동으로 다시 잡기')}>자동으로 다시 잡기</button>
      </div>
      <p className="hint why-slot">{busyWhy ?? ''}</p>
    </fieldset>
  </section>
}

/** 「움직임: 없음 / 흐르는 물」 in the asset's settings row (m41-tile-motion.md 1-1). Turning off asks first. */
export function TileMotionSetting({ root, assetId, state, setMessage, onChanged, onOpen }: {
  root: string; assetId: string; state: { on: boolean; why: string | null }
  setMessage: (message: string | null) => void; onChanged: (on: boolean, message: string) => void; onOpen: () => void
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const turn = async (on: boolean) => {
    setAsking(false)
    setBusy(true)
    const answer = await window.aixelStages.setTilesetMotion({ root, assetId }, on)
    setBusy(false)
    if (!answer.ok) return setMessage(`움직임을 바꾸지 못했습니다: ${answer.error}`)
    onChanged(on, on ? '단계 끝에 「06 움직임」을 붙였습니다. 움직임을 처음 확정할 때까지 게임에는 지금처럼 조각 자르기 판을 보냅니다.'
      : '「06 움직임」을 뺐습니다. 만든 판은 남아 있어 다시 켜면 돌아옵니다.')
  }
  return <span className="hint tile-motion-setting">
    움직임
    <span className="seg" role="group" aria-label="움직임">
      <button type="button" aria-pressed={!state.on} disabled={busy} onClick={() => state.on && setAsking(true)}>없음</button>
      <button type="button" aria-pressed={state.on} disabled={busy || (!state.on && !!state.why)} onClick={() => !state.on && void turn(true)}>흐르는 물</button>
    </span>
    {asking ? <>
      {' '}끄면 06 움직임 단계가 빠지고 게임에는 조각 자르기 판을 보냅니다.
      <button type="button" className="btn btn-sm" onClick={() => void turn(false)}>끄기</button>
      <button type="button" className="btn btn-sm" onClick={() => setAsking(false)}>취소</button>
    </> : state.on ? <button type="button" className="btn btn-sm" onClick={onOpen}>움직임 단계 열기 →</button>
      : state.why ? ` ${state.why}` : null}
  </span>
}

