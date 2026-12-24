import { MotionGifAction } from '../timeline/MotionGif'
import { useEffect, useState } from 'react'
import type { PoseSession } from '../../../shared/motionPose'
import { motionPictureWords, type MotionGroup, type MotionView, type PolishView } from '../../../shared/motions'
import { partNamesIn } from '../../../shared/partNames'
import { DIRECTION_WORDS } from '../../../shared/rig'
import type { PolishJob, RunView } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import { fitZoom, gameZoom, useArea } from '../../common/pictureZoom'
import { RunButton, useRunChoice } from '../../common/RunChoice'
import type { WorkspaceCommand } from '../contract'
import type { RunReview } from '../../stage/useRunReview'
import { partialPolish, pendingCuts, startPolish } from './startPolish'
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
  /** W117: only for a walk without the new look. */
  rewalk?: WorkspaceCommand
  sequence?: WorkspaceCommand
  take: () => void
  reload: () => void
  discard: () => void
  cancel: (runId: string) => void
}

type Frame = PolishView['frames'][number]
const failures = (f: Frame) => Object.entries(f.checks).filter(([, n]) => n > 0).map(([name, n]) => name + ' ' + n)
const problems = (f: Frame) => [...failures(f), ...(f.foreign ? [`팔레트 밖 색 ${f.foreign}칸`] : []), ...f.notices.map(note => partNamesIn(note))]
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
  const [changed, changes] = useState(false)
  const [hidden, overlap] = useState(false)
  const [split, slide] = useState(0)
  const [picked, scale] = useState<number | 'game' | 'fit' | null>(null)
  const { ref, area } = useArea<HTMLDivElement>()
  const [reason, write] = useState('')
  const [overwriteHand, overwrite] = useState(false)
  const here = runs.filter(r => r.target.stageId === stageId)
  const live = here.find(active)
  const pending = here.find(waiting)
  const last = here[0]
  const stopped = last?.state === 'failed' || last?.state === 'canceled'
  const retry = partialPolish(here, stageId, view)
  const data = pending ? candidate.result?.polish : view?.polish
  const frames = data?.frames ?? []
  const i = Math.min(index, frames.length - 1)
  const frame = frames[i]
  const game = gameZoom()
  // The 1배 picture and the gap (10%) stand beside the large one.
  const whole = data && area ? fitZoom(data, { width: area.width * 0.9 - data.width, height: area.height }) : 4
  // A picture too tall for 4배 opens whole, so a boss is not cut to an empty corner.
  const zoomed = picked ?? (whole < 4 ? 'fit' : 4)
  const zoom = zoomed === 'game' ? game.zoom : zoomed === 'fit' ? whole : zoomed
  const footLine = frame?.footLine
  const footDelta = footLine ? footLine.row - footLine.ground : 0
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
  const foreign = frames.reduce((n, f) => n + f.foreign, 0)
  const issues = frames.filter(f => problems(f).length)
  const refresh = () => act('다시 검사 중', () => window.aixelMotions.open(target), '다시 검사함')
  return <main className="motion-polish" aria-busy={!!busy}>
    <header>
      <button disabled={!!busy} onClick={props.back}>‹ 동작</button>
      <strong>{name}</strong>
      <button disabled={!!busy || !session} onClick={() => session && props.pose(session)}>자세</button>
      {props.rewalk && <button disabled={!!props.rewalk.disabledWhy} onClick={props.rewalk.run}>{props.rewalk.label}</button>}
      <span>› 다듬기 › 검토 › 확정</span>
      {view?.confirmedSame && <strong>{view.version}판 확정 · {view.versionReview}</strong>}
      {view && !view.confirmedSame && <strong>{motionPictureWords({ version: view.version, hasDraft: !!view.draftHash, draftChanged: true, poseId })}</strong>}
      {count > 0 && <span>받기 전 {count}방향</span>}
      {frame && !live && !pending && <button disabled={!!busy} onClick={() => props.edit(frame.id)}>직접 손질</button>}
      {frame && props.sequence && <button disabled={!!busy} onClick={props.sequence.run}>{props.sequence.label}</button>}
    </header>
    <nav aria-label="다듬기 방향">{directions.map(d => {
      const history = runs.filter(r => r.target.stageId === d.stageId)
      const current = history.find(active)
      const received = d.stageId === stageId ? frames.some(f => f.received) : !!d.polishedStage
      const state = d.kept ? '지금 그림 유지' : !d.stageId ? '부위 판 대기' : current ? progress(current) : history.some(waiting) ? '받기 전'
        : history[0]?.state === 'failed' ? '실패' : history[0]?.state === 'canceled' ? '멈춤' : received ? '결과' : '초안'
      return <button key={d.dir} disabled={!!busy || !d.stageId} aria-pressed={dir === d.dir}
        onClick={() => d.stageId && props.open(d.stageId)}>{DIRECTION_WORDS[d.dir]} · {state}</button>
    })}</nav>
    <div role="status">{busy || (live ? `${dir ? DIRECTION_WORDS[dir] : name} · ${progress(live)}` : props.note)}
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
        {dir && DIRECTION_WORDS[dir]} {pending.task.kind === 'stage' && pending.task.polish?.cuts.length}컷 받기</button>
    </section>}
    {!pending && !live && foreign > 0 && view?.draftHash && <section role="alert">
      팔레트 밖 색 {foreign}칸
      <button disabled={!!busy} onClick={() => act('팔레트 색으로 바꾸는 중',
        () => window.aixelMotions.fixPalette(target, view.draftHash!))}>가장 가까운 팔레트 색으로 바꾸기</button>
      <button disabled={!!busy} onClick={() => props.edit(frames.find(f => f.foreign)!.id)}>손질 열기</button>
    </section>}
    {!pending && !live && <section>
      {retry && <RunButton pick={pick} label={`이어서 다듬기 · ${retry.remaining}컷`}
        disabled={locked} onClick={() => run(retry.job)} />}
      {!retry && !!cuts.length && <RunButton pick={pick} label={`${frames.some(f => f.received) ? '바뀐 컷 다시 다듬기' : '다듬기'} · ${cuts.length}컷`}
        disabled={locked} onClick={() => run({ cuts, overwriteHand, reason })} />}
      {!retry && frame && <>
        <input aria-label="고칠 곳과 이유" placeholder="고칠 곳과 이유 (선택)" value={reason} onChange={e => write(e.target.value)} />
        {frames.some(f => f.hand) && <label><input type="checkbox" checked={overwriteHand} onChange={e => overwrite(e.target.checked)} />손질한 컷도</label>}
        <RunButton pick={pick} label={frame.stale ? '이 컷 다시 다듬기' : `컷 ${i + 1} 다시 다듬기`}
          disabled={locked || !!frame.keysPending.length || (frame.hand && !overwriteHand)} onClick={() => run({ cuts: [frame.id], reason, overwriteHand })} />
        {!!frame.keysPending.length && <span>양옆 주요 컷을 먼저 다듬고 받아 주세요. 손질한 컷은 그대로 둘 수도 있습니다.</span>}
        {frame.stale && view?.draftHash && data && <button disabled={!!busy} onClick={() => act('기준 갱신 중',
          () => window.aixelMotions.keepCut(target, frame.id, view.draftHash!, data.poseStamp), '그림을 그대로 둠')}>그대로 두기</button>}
        <button disabled={!!busy} onClick={refresh}>다시 검사</button>
      </>}
    </section>}
    {view && frame && !live && !pending && frames.every(f => f.received && !f.stale) &&
      <MotionReview target={target} view={view} runs={runs} busy={busy} act={act} />}
    {frame && data && <>
      <section>
        <button onClick={() => play(!playing)}>{playing ? '■ 멈춤' : '▶ 반복 재생'}</button>
        <label>초안 <input aria-label="밀어 보기" type="range" value={split} onChange={e => slide(+e.target.value)} /> 다듬은 그림</label>
        <button aria-pressed={shade} onClick={() => depth(!shade)}>깊이 명암</button>
        <button aria-pressed={changed} onClick={() => changes(!changed)}>바뀐 칸</button>
        <button aria-pressed={hidden} onClick={() => overlap(!hidden)}>가림 겹쳐 보기</button>
        <button aria-pressed={zoomed === 'game'} onClick={() => scale('game')}>게임 배율 · {game.times}배</button>
        <button aria-pressed={zoomed === 'fit'} onClick={() => scale('fit')}>전체 맞춤</button>
        <select aria-label="확대" value={typeof zoomed === 'number' ? zoomed : ''} onChange={e => scale(+e.target.value)}>
          {typeof zoomed === 'number' ? null : <option value="" disabled>{Number(zoom.toFixed(2))}배</option>}{[2, 3, 4, 6, 8].map(z => <option key={z} value={z}>{z}배</option>)}</select>
      </section>
      <div className="mp-stage" ref={ref}>
        {[1, zoom].map((z, n) => <div className="polish-picture" key={n} style={{ width: data.width * z, height: data.height * z }}>
          <img src={shade ? frame.draft : frame.before} style={{ clipPath: `inset(0 ${100-split}% 0 0)` }} alt="초안" />
          <img src={shade ? frame.after : frame.raw} style={{ clipPath: `inset(0 0 0 ${split}%)` }} alt={n ? '크게 본 결과' : '1배 결과'} />
          {changed && <img src={frame.changed} alt="바뀐 칸" />}
          {hidden && <img src={frame.hidden} alt="가림" />}
        </div>)}
      </div>
      <section>
        <strong>{i + 1}번 · {failures(frame).length ? '확정 전 확인' : '✓ 5검사'}</strong>
        {shade && frame.shadeSkipped !== undefined && <span>더 어두운 허용색이 없어 원색 유지 {frame.shadeSkipped}칸</span>}
        {footLine && <span>발 줄 {footLine.row} · 바닥선 {footLine.ground} · {footDelta === 0 ? '차이 없음' : footDelta < 0 ? '위 ' + -footDelta + 'px' : '아래 ' + footDelta + 'px'}</span>}
        <span>{problems(frame).join(' · ')}</span>
        <details><summary>검사 목록 · {issues.length}컷 (N)</summary>
          {frames.map((f,n) => problems(f).length ? <button key={f.id} onClick={() => { move(n); overlap(!!f.notices.length) }}>
            {n + 1}번 · {problems(f).join(' · ')}</button> : null)}
        </details>
      </section>
      <div className="polish-strip">{frames.map((f,n) => <button key={f.id} aria-pressed={i === n} onClick={() => move(n)}>
        <img src={shade ? f.after : f.raw} alt="" />{n + 1}{f.key && ' ◆'}{f.stale ? ' · 자세 바뀜' : !f.received && ' · 초안'}
        {f.hand && ' · 손질'}{failures(f).length || f.foreign ? ' · 확인' : !!f.notices.length && ' · 알림'}
      </button>)}{!pending && view?.draftHash && <MotionGifAction source={{ target, hash: view.draftHash,
        version: view.confirmedSame ? view.version ?? undefined : undefined, polish: true }} />}</div>
    </>}
  </main>
}

function MotionReview({ target, view, runs, busy, act }: Pick<Props, 'target' | 'runs' | 'busy' | 'act'> & { view: MotionView }) {
  const { root, assetId, stageId } = target
  const [group, show] = useState<MotionGroup>()
  const [error, fail] = useState('')
  const [reason, explain] = useState('')
  const [message, tell] = useState('')
  const runState = runs.map(r => [r.runId, r.state, r.decision].join('/')).join(',')
  useEffect(() => {
    let current = true
    show(undefined)
    fail('')
    window.aixelMotions.group({ root, assetId, stageId }).then(
      result => { if (current) show(result) }, e => { if (current) fail(String(e)) })
    return () => { current = false }
  }, [root, assetId, stageId, view, runState])
  const ready = group?.ready ?? []
  const unreviewed = ready.filter(d => !d.reviewed)
  const single = new Set(unreviewed.filter(d => d.producers.length === 1).map(d => d.producers[0]))
  const pick = useRunChoice('none', null, { root, assetId, exclude: single.size === 1 ? [...single][0] : undefined })
  const eligible = unreviewed.filter(d => !d.producers.some(t => t === pick.choice.tool))
  const mixed = unreviewed.filter(d => d.producers.length > 1)
  const issues = ready.reduce((n, d) => n + d.issues, 0)
  const skip = ready.some(d => !d.reviewed)
  const blocked = ready.filter(d => !d.canConfirm)
  const refused = ready.filter(d => d.reviewNo)
  const needsReason = issues > 0 || refused.length > 0
  const submit = (review: boolean) => group && act(review ? '검토 요청 중' : '방향별 판 확정 중', async () => {
    tell('')
    const result = review
      ? await window.aixelMotions.reviewGroup(target, group.hash, { type: 'cli', choice: pick.choice })
      : await window.aixelMotions.confirmGroup(target, group.hash, issues > 0, reason)
    const done = ready.filter(d => result.completed.includes(d.dir)).map(d => review ? DIRECTION_WORDS[d.dir] : `${d.name} ${d.nextVersion}판`)
    tell([done.length ? (review ? '검토 요청 · ' : '확정 · ') + done.join(' · ') : '',
      ...result.failed.map(d => `${DIRECTION_WORDS[d.dir]} 실패 · ${d.error}`)].filter(Boolean).join(' · '))
    return window.aixelMotions.open(target)
  })
  return <section aria-label="검토와 확정">
    {error && <span role="alert">{error}</span>}
    {message && <span>{message}</span>}
    {view.review && <details><summary>그림 검토 · {view.review.tool}</summary>{view.review.report}</details>}
    {!!group?.waiting.length && <span>{group.waiting.map(d => DIRECTION_WORDS[d]).join(' · ')} 방향 기다림</span>}
    {!!ready.length && <>
      <span>{ready.map(d => `${d.name} ${d.nextVersion}판`).join(' · ')}</span>
      {!!eligible.length && <RunButton pick={pick} label={single.size > 1 ? eligible.map(d => DIRECTION_WORDS[d.dir]).join(' · ') + ' 검토 요청' : '검토 요청'}
        title="그림만 보고 동작이 읽히는지 봅니다" disabled={!!busy || !!pick.why} onClick={() => submit(true)} />}
      {single.size > 1 && <span>검토 모델을 바꾸면 다른 방향을 검토할 수 있습니다.</span>}
      {mixed.map(d => <span key={d.dir}>{DIRECTION_WORDS[d.dir]} · 독립 검토 불가 · 두 모델이 모두 그려서 검토 없이 확정할 수 있습니다.</span>)}
      {blocked.map(d => <span key={d.dir} role="alert">{DIRECTION_WORDS[d.dir]} 방향의 자세와 결과를 확인해 주세요.</span>)}
      {refused.map(d => <span key={d.dir}>{DIRECTION_WORDS[d.dir]} · {d.reviewNo}</span>)}
      {needsReason && <input aria-label="확정 까닭" placeholder="확정 까닭" value={reason} onChange={e => explain(e.target.value)} />}
      {issues > 0 && <span>지적 {issues}건{skip && ' · 검토 없이 확정'}</span>}
      <button className="primary" disabled={!!busy || !!blocked.length || (needsReason && !reason.trim())} onClick={() => submit(false)}>
        {issues ? '지적 남긴 채 확정' : skip ? '검토 없이 확정' : '확정'}
      </button>
    </>}
  </section>
}
