import { useEffect, useState } from 'react'
import type { PoseSession } from '../../../shared/motionPose'
import type { MotionView, PolishView } from '../../../shared/motions'
import type { PolishJob, RunView } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import { RunButton, type useRunChoice } from '../../common/RunChoice'
import type { RunReview } from '../../stage/useRunReview'
import { pendingCuts, startPolish } from './startPolish'
import './motionPolish.css'

interface Props {
  target: StageTarget
  name: string
  poseId: string
  view: MotionView | null
  runs: RunView[]
  candidate: RunReview
  receiveError: string | null
  busy: string | null
  note?: string
  pick: ReturnType<typeof useRunChoice>
  act: (message: string, job: () => Promise<MotionView | void>, done?: string) => Promise<void>
  open: (stageId: string) => void
  edit: (frameId: string) => void
  pose: (session: PoseSession) => void
  back: () => void
  take: () => void
  reload: () => void
  discard: () => void
  cancel: (runId: string) => void
}

type Frame = PolishView['frames'][number]
const failures = (f: Frame) => Object.entries(f.checks).filter(([, n]) => n > 0).map(([name, n]) => name + ' ' + n)
const problems = (f: Frame) => [...failures(f), ...f.notices]
const active = (run: RunView) => run.state === 'running' || run.state === 'queued'
const progress = (run: RunView) => run.state === 'queued' ? 'AI 대기 중' : run.task.kind === 'check' ? '검토 중'
  : run.progress.total ? `↻ ${run.progress.done ?? 0}/${run.progress.total}` : '다듬는 중'
const waiting = (run: RunView) => run.task.kind === 'stage' && run.task.polish && run.decision === 'waiting'

export function MotionPolishWork(props: Props) {
  const { target, poseId, name, view, runs, busy, pick, act, candidate } = props
  const { root, assetId, stageId } = target
  const [session, update] = useState<PoseSession>()
  const [error, fail] = useState('')
  const [index, select] = useState(0)
  const [playing, play] = useState(false)
  const [shade, depth] = useState(true)
  const [shadow, ground] = useState(true)
  const [changed, changes] = useState(false)
  const [hidden, overlap] = useState(false)
  const [split, slide] = useState(0)
  const [zoom, scale] = useState(4)
  const [reason, write] = useState('')
  const [overwriteHand, overwrite] = useState(false)
  const here = runs.filter(r => r.target.stageId === stageId)
  const live = here.find(active)
  const pending = here.find(waiting)
  const last = here[0]
  const stopped = last?.state === 'failed' || last?.state === 'canceled'
  const retry = stopped && last.task.kind === 'stage' ? last.task.polish : undefined
  const data = pending ? candidate.result?.polish : view?.polish
  const frames = data?.frames ?? []
  const i = Math.min(index, frames.length - 1)
  const frame = frames[i]
  const doc = session?.view?.document
  const all = doc?.kind === 'motion' ? doc.cuts.map(c => c.id) : []
  const dir = session?.directions.find(d => d.stageId === stageId)?.dir
  const cuts = view ? pendingCuts(view, all, overwriteHand) : []
  const move = (n: number) => { play(false); select(n) }
  useEffect(() => {
    let live = true
    window.aixelMotions.pose({ root, assetId }, { type: 'open', id: poseId }).then(
      value => { if (live) update(value) }, e => { if (live) fail(String(e)) })
    return () => { live = false }
  }, [root, assetId, poseId])
  useEffect(() => {
    if (!playing || !frame) return
    const timer = setTimeout(() => select((i + 1) % frames.length), view?.frames[i]?.durationMs ?? 100)
    return () => clearTimeout(timer)
  }, [playing, frame, i])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!frames.length || e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[role=dialog]'))) return
      if (e.key === '.') move((i + 1) % frames.length)
      if (e.key === ',') move((i + frames.length - 1) % frames.length)
      if (e.key.toLowerCase() !== 'n') return
      const n = frames.findIndex((_, n) => problems(frames[(i + n + 1) % frames.length]).length)
      if (n >= 0) move((i + n + 1) % frames.length)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [i, frames])
  const run = (job: PolishJob) => view && act('다듬기 시작 중', () => startPolish(target, { type: 'cli', choice: pick.choice }, view, job))
  const locked = !!busy || !!pick.why || !view
  const directions = session?.directions.filter(d => !d.flip) ?? []
  const count = directions.filter(d => runs.some(r => r.target.stageId === d.stageId && waiting(r))).length
  const issues = frames.filter(f => problems(f).length)
  const refresh = () => act('다시 검사 중', () => window.aixelMotions.open(target), '다시 검사함')
  return <main className="motion-polish" aria-busy={!!busy}>
    <header>
      <button disabled={!!busy} onClick={props.back}>‹ 동작</button>
      <strong>{name}</strong>
      <button disabled={!!busy || !session} onClick={() => session && props.pose(session)}>자세</button>
      <span>› 다듬기 › 검토 › 확정</span>
      {view?.confirmedSame && <strong>{view.version}판 확정 · {view.versionReview}</strong>}
      {count > 0 && <span>받기 전 {count}방향</span>}
      {frame && !live && !pending && <button disabled={!!busy} onClick={() => props.edit(frame.id)}>직접 손질</button>}
    </header>
    <nav aria-label="다듬기 방향">{directions.map(d => {
      const history = runs.filter(r => r.target.stageId === d.stageId)
      const current = history.find(active)
      const state = !d.stageId ? '부위 판 대기' : current ? progress(current) : history.some(waiting) ? '받기 전'
        : history[0]?.state === 'failed' ? '실패' : history[0]?.state === 'canceled' ? '멈춤' : d.polishedStage ? '결과' : '초안'
      return <button key={d.dir} disabled={!!busy || !d.stageId} aria-pressed={dir === d.dir}
        onClick={() => d.stageId && props.open(d.stageId)}>{d.dir} · {state}</button>
    })}</nav>
    <div role="status">{busy || (live ? `${dir ?? name} · ${progress(live)}` : props.note)}
      {stopped && !live && (last.failure?.reason ?? '실행을 멈췄습니다.')}
      {error && <span role="alert">{error}</span>}
    </div>
    {live && <button onClick={() => props.cancel(live.runId)}>멈추기</button>}
    {pending && <section>
      {props.receiveError && <><span role="alert">{props.receiveError}</span><button onClick={props.reload}>후보 다시 읽기</button></>}
      {!!candidate.result?.overlaps.length && <>
        <button onClick={() => candidate.onKeepAll('ai')}>겹친 픽셀 후보로</button>
        <button onClick={() => candidate.onKeepAll('mine')}>겹친 픽셀 내 것</button>
        {candidate.picksMissing > 0 && `겹친 픽셀 ${candidate.picksMissing}개 고르기 먼저`}
      </>}
      <button disabled={!!busy} onClick={props.discard}>버리기</button>
      <button className="primary" disabled={!!busy || !data || candidate.reading || !candidate.picks} onClick={props.take}>
        {dir} {pending.task.kind === 'stage' && pending.task.polish?.cuts.length}컷 받기</button>
    </section>}
    {!pending && !live && <section>
      {retry && <RunButton pick={pick} label={`이어서 다듬기 · ${retry.cuts.length - (last.progress.done ?? 0)}컷`}
        disabled={locked} onClick={() => run({ ...retry, resume: last.runId })} />}
      {!!cuts.length && <RunButton pick={pick} label={`${frames.some(f => f.received) ? '바뀐 컷 다시 다듬기' : '다듬기'} · ${cuts.length}컷`}
        disabled={locked} onClick={() => run({ cuts, overwriteHand, reason })} />}
      {frame && <>
        <input aria-label="고칠 곳과 이유" placeholder="고칠 곳과 이유 (선택)" value={reason} onChange={e => write(e.target.value)} />
        {frames.some(f => f.hand) && <label><input type="checkbox" checked={overwriteHand} onChange={e => overwrite(e.target.checked)} />손질한 컷도</label>}
        <RunButton pick={pick} label={frame.stale ? '이 컷 다시 다듬기' : `컷 ${i + 1} 다시 다듬기`}
          disabled={locked || (frame.hand && !overwriteHand)} onClick={() => run({ cuts: [frame.id], reason, overwriteHand })} />
        {frame.stale && view?.draftHash && data && <button disabled={!!busy} onClick={() => act('기준 갱신 중',
          () => window.aixelMotions.keepCut(target, frame.id, view.draftHash!, data.poseStamp), '그림을 그대로 둠')}>그대로 두기</button>}
        <button disabled={!!busy} onClick={refresh}>다시 검사</button>
      </>}
    </section>}
    {frame && data && <>
      <section>
        <button onClick={() => play(!playing)}>{playing ? '■ 멈춤' : '▶ 반복 재생'}</button>
        <label>초안 <input aria-label="밀어 보기" type="range" value={split} onChange={e => slide(+e.target.value)} /> 다듬은 그림</label>
        <button aria-pressed={shade} onClick={() => depth(!shade)}>깊이 명암</button>
        <button aria-pressed={shadow} onClick={() => ground(!shadow)}>바닥 그림자</button>
        <button aria-pressed={changed} onClick={() => changes(!changed)}>바뀐 칸</button>
        <button aria-pressed={hidden} onClick={() => overlap(!hidden)}>가림 겹쳐 보기</button>
        <select aria-label="확대" value={zoom} onChange={e => scale(+e.target.value)}>{[2, 3, 4, 6, 8].map(z => <option key={z} value={z}>{z}배</option>)}</select>
      </section>
      <div className="mp-stage">
        {[1, zoom].map(z => <div className="polish-picture" key={z} style={{ width: data.width * z, height: data.height * z }}>
          {shadow && <img src={data.shadow} alt="" />}
          <img src={shade ? frame.draft : frame.before} style={{ clipPath: `inset(0 ${100-split}% 0 0)` }} alt="초안" />
          <img src={shade ? frame.after : frame.raw} style={{ clipPath: `inset(0 0 0 ${split}%)` }} alt={z + '배 결과'} />
          {changed && <img src={frame.changed} alt="바뀐 칸" />}
          {hidden && <img src={frame.hidden} alt="가림" />}
        </div>)}
      </div>
      <section>
        <strong>{i + 1}번 · {failures(frame).length ? '확정 전 확인' : '✓ 5검사'}</strong>
        <span>{problems(frame).join(' · ')}</span>
        <details><summary>검사 목록 · {issues.length}컷 (N)</summary>
          {frames.map((f,n) => problems(f).length ? <button key={f.id} onClick={() => { move(n); overlap(!!f.notices.length) }}>
            {n + 1}번 · {problems(f).join(' · ')}</button> : null)}
        </details>
      </section>
      <div className="polish-strip">{frames.map((f,n) => <button key={f.id} aria-pressed={i === n} onClick={() => move(n)}>
        <img src={shade ? f.after : f.raw} alt="" />{n + 1}{f.key && ' ◆'}{f.stale ? ' · 자세 바뀜' : !f.received && ' · 초안'}
        {f.hand && ' · 손질'}{failures(f).length ? ' · 확인' : !!f.notices.length && ' · 알림'}
      </button>)}</div>
    </>}
  </main>
}
