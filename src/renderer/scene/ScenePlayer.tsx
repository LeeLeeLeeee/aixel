import { useEffect, useRef, useState } from 'react'
import type { SceneCutKey, SceneDirectionId } from '../../shared/scene'
import type { SceneSetView } from '../../shared/sceneEditor'
import type { StageTarget } from '../../shared/stages'
import { Single, Slider, type Backdrop, type Mark } from '../stage/Picture'
import { StageWorkspace, type StageWorkspaceProps } from '../workspace/assets/StageWorkspace'
import { placeOf, rememberPlace } from '../workspace/place'
import { timelineSpans } from '../workspace/timeline/playback'
import type { TimelineSpeed } from '../workspace/timeline/types'
import { WorkspaceTimeline } from '../workspace/timeline/WorkspaceTimeline'
import { Icon } from '../common/IconButton'
import { DIRECTION_WORDS } from './sceneValues'
import './sceneEditor.css'

const COMPASS_POSITION: Record<SceneDirectionId, string> = {
  nw: '1 / 1', n: '1 / 2', ne: '1 / 3',
  w: '2 / 1', single: '2 / 2', e: '2 / 3',
  sw: '3 / 1', s: '3 / 2', se: '3 / 3'
}

type Loaded = { key: string; set: SceneSetView | null; error: string | null }
type Make = { why: string | null; secondary?: boolean; onMake: (set: SceneSetView, cut: SceneCutKey) => void }
type PlayerProps = {
  label: string
  open: { checkId: string; marks: Mark[] } | null
  backdrop: Backdrop
  make?: Make
  workspace?: StageWorkspaceProps
}

function useSceneSet(target: StageTarget, source: { version: number | null; readKey: string } | undefined) {
  const key = source ? `${target.assetId}/${target.stageId}/${source.version ?? 'draft'}/${source.readKey}` : null
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!source || !key) return
    let live = true
    void window.aixelScene.renderSet(target, source.version).then((r) => {
      if (live) setLoaded({ key, set: r.ok ? r.value : null, error: r.ok ? null : r.error })
    }, (error: unknown) => {
      if (live) setLoaded({ key, set: null, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { live = false }
    // The key names the target, the version and what it holds.
  }, [key, retry])
  return {
    loaded: loaded?.key === key ? loaded : null,
    reload: () => { setLoaded(null); setRetry((n) => n + 1) }
  }
}

/**
 * 04/05 on the stage screen: one render set played by direction and cut. The picture keeps its box and the bar keeps
 * its buttons whatever the direction, cut, playback or 1배 보기; a check that names a cut opens that cut with its marks.
 */
export function ScenePlayer(p: PlayerProps & {
  target: StageTarget
  /** The version shown, or null for the draft. */
  version: number | null
  /** Changes when what `version` names changes (the draft hash), so the set is read again. */
  readKey: string
  comparison?: { version: number; readKey: string; label: string; make?: Make; opacity?: number }
}): React.JSX.Element {
  const loaded = useSceneSet(p.target, p)
  const compared = useSceneSet(p.target, p.comparison)
  if (!p.comparison) return <Player {...p} {...loaded} />
  const { label, make, opacity } = p.comparison
  return (
    <div className={opacity === undefined ? 'scene-compare' : 'scene-compare scene-compare-overlay'}>
      <Player {...compared} label={label} make={make} open={null} backdrop={p.backdrop} />
      <Player {...p} {...loaded} overlay={opacity === undefined ? undefined : { ...compared, label, opacity }} />
    </div>
  )
}

type SetSource = ReturnType<typeof useSceneSet>

function Player(p: PlayerProps & SetSource & { target?: StageTarget; overlay?: SetSource & { label: string; opacity: number } }): React.JSX.Element {
  const placeTarget = p.workspace ? p.target : undefined
  const [place] = useState(() => placeTarget ? placeOf(placeTarget.root, placeTarget.assetId, placeTarget.stageId) : null)
  const [direction, setDirection] = useState(place?.direction ?? null)
  const [frame, setFrame] = useState(() => Math.max(0, Number.parseInt(place?.frameId ?? '', 10) || 0))
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<TimelineSpeed>(1)
  const [repeat, setRepeat] = useState<boolean | null>(null)
  const [oneToOne, setOneToOne] = useState(place?.view?.zoom === 1)

  const set = p.loaded?.set ?? null
  const loop = repeat ?? !!set?.loop
  const row = set?.directions.find(({ id }) => id === direction) ?? set?.directions.find(({ id }) => id === set.baseDirection) ?? null
  const count = row?.frames.length ?? 0
  const at = Math.min(frame, Math.max(0, count - 1))
  const cut = row?.frames[at] ?? null
  const comparison = p.overlay?.loaded
  const before = row ? comparison?.set?.directions.find(({ id }) => id === row.id)?.frames[at] : undefined
  const overlayWhy = !p.overlay ? null : !comparison ? '비교 렌더 읽는 중'
    : comparison.error ? `비교 렌더 읽기 실패 · ${comparison.error}`
    : !comparison.set ? '비교 렌더 없음'
    : before?.problem ? `비교 컷 읽기 실패 · ${before.problem}`
    : cut?.png && !before?.png ? '앞 그림에 이 컷 없음' : null
  const openCut: SceneCutKey | null = (p.open && set?.cutChecks[p.open.checkId]) || null

  // A check that names a cut opens it and stops playback.
  useEffect(() => {
    if (!openCut) return
    setDirection(openCut.direction)
    setFrame(openCut.frame)
    setPlaying(false)
  }, [openCut?.direction, openCut?.frame, p.open?.checkId])

  // How much of the cut on screen has played, in its own time: a new speed or 반복 waits only for the rest.
  const played = useRef<{ cut: typeof cut; ms: number }>({ cut: null, ms: 0 })
  useEffect(() => {
    if (!playing || !cut || count < 2) {
      played.current = { cut: null, ms: 0 }
      return
    }
    if (played.current.cut !== cut) played.current = { cut, ms: 0 }
    const now = played.current
    const from = performance.now()
    const timer = setTimeout(() => {
      if (at + 1 < count) return setFrame(at + 1)
      if (loop) return setFrame(0)
      setPlaying(false)
    }, Math.max(0, cut.durationMs - now.ms) / speed)
    return () => {
      clearTimeout(timer)
      now.ms += (performance.now() - from) * speed
    }
  }, [playing, at, count, cut, loop, speed])

  const currentDirection = row?.id
  useEffect(() => {
    if (!placeTarget || !cut || !currentDirection || playing) return
    rememberPlace(placeTarget.root, { assetId: placeTarget.assetId, stageId: placeTarget.stageId, direction: currentDirection,
      frameId: String(at), ...(oneToOne && { view: { zoom: 1, scrollLeft: 0, scrollTop: 0 } }) })
  }, [placeTarget, cut, currentDirection, at, oneToOne, playing])

  const step = (by: number): void => {
    setPlaying(false)
    setFrame((at + by + count) % count)
  }
  const waitWhy = !p.loaded ? '렌더 읽는 중'
    : p.loaded.error ? `렌더 읽기 실패 · ${p.loaded.error}`
    : !set ? '렌더 없음' : null
  const cutWhy = waitWhy ?? (count < 2 ? '정지 · 1컷' : null)
  const status = cutWhy ?? (set ? `${set.canvas.width}×${set.canvas.height}px · ${loop ? '반복' : '한 번'} 재생` : '')
  const where = row && cut ? ` · ${DIRECTION_WORDS[row.id]} · 컷 ${at + 1}/${count} · ${cut.durationMs}ms${cut.takenAtMs === null ? '' : ` · 클립 ${cut.takenAtMs}ms`}` : ''
  const sameCut = !!openCut && !!row && openCut.direction === row.id && openCut.frame === at
  const label = `${p.label}${where}${oneToOne ? ' · 1배' : ''}${cut?.problem ? ` · ${cut.problem}` : ''}`
  const marks = sameCut ? p.open!.marks : []
  const anchor = p.workspace ? set?.anchor : null
  const picture = p.overlay && before?.png && cut?.png ? <Slider before={before.png} after={cut.png} beforeLabel={p.overlay.label} afterLabel={label}
        marks={marks} backdrop={p.backdrop} opacity={p.overlay.opacity} oneToOne={oneToOne} />
        : <Single src={cut?.png ?? null} label={label} marks={marks}
          backdrop={p.backdrop} paint={null} oneToOne={oneToOne}
          overlay={anchor ? (scale) => <span className="f3-mark f3-mark-anchor" title="기준점"
            style={{ left: anchor.x * scale, top: anchor.y * scale }} /> : undefined} />
  if (p.workspace) {
    const columns = row?.frames.map(({ durationMs }, index) => ({ id: String(index), label: `컷 ${index + 1}`, durationMs })) ?? []
    const make = p.make
    const next = p.workspace.next ?? (make && set && row && cut ? {
      id: 'design-source', label: '픽셀 캐릭터 만들기',
      disabledWhy: make.why ?? (cut.png ? null : '렌더 그림을 읽지 못했습니다'),
      run: () => make.onMake(set, { direction: row.id, frame: at })
    } : null)
    return <StageWorkspace {...p.workspace} next={next} info={`${status}${where}`} right="list"
      properties={set && row ? <section className="f3-kind-properties" aria-label="렌더 속성">
        <h2>방향</h2>
        <div className="f3-compass" role="group" aria-label="방향">
          {!set.directions.some(({ id }) => id === 'single') && <Icon name="compass" />}
          {set.directions.map(({ id, frames }) => <button key={id} type="button" className="ws-btn"
            style={{ gridArea: COMPASS_POSITION[id] }} aria-pressed={row.id === id} disabled={!frames.length}
            onClick={() => { setDirection(id); setFrame(Math.min(at, frames.length - 1)); setPlaying(false) }}>
            {DIRECTION_WORDS[id]}
          </button>)}
        </div>
        <dl className="f3-properties-values">
          <div><dt>고른 방향</dt><dd>{DIRECTION_WORDS[row.id]}</dd></div>
          <div><dt>기준 방향</dt><dd>{DIRECTION_WORDS[set.baseDirection]}</dd></div>
          {anchor && <div><dt>기준점</dt><dd>{anchor.x}, {anchor.y}</dd></div>}
          {cut && <div><dt>컷</dt><dd>{at + 1} / {count}</dd></div>}
        </dl>
        {count === 1 && <p className="dim-text">컷이 하나라 재생 없음</p>}
      </section> : undefined}
      canvas={<div className="f3-stage-canvas">{picture}</div>}
      bar={<>
        <button type="button" className="ws-btn" aria-pressed={oneToOne} disabled={!!waitWhy}
          onClick={() => setOneToOne(!oneToOne)}>1배 보기</button>
        {(p.loaded?.error || cut?.problem) && <button type="button" className="ws-btn" onClick={p.reload}>렌더 다시 읽기</button>}
      </>}
      timeline={set && row && cut ? <WorkspaceTimeline
        axis={{ kind: 'columns', columns }}
        playback={{ playing, sceneMs: timelineSpans(columns)[at]?.startMs ?? 0, speed, repeat: loop, canPlay: !cutWhy,
          toggle: () => setPlaying(!playing), setSpeed, setRepeat }}
        rows={[row].map(({ id, frames }) => ({ id, name: DIRECTION_WORDS[id],
          note: id === set.baseDirection ? '기준 방향' : undefined,
          cells: Object.fromEntries(frames.map(({ png, problem }, index) => [String(index),
            png ? <img className="f3-cut-thumb" src={png} alt="" /> : problem ? '읽기 실패' : null])) }))}
        selection={{ rowId: row.id, cutId: String(at) }} onCommand={(command) => {
          if (command.type === 'selectCut' || command.type === 'selectCell') setFrame(Number(command.cutId))
          setPlaying(false)
        }} /> : null} />
  }
  return (
    <div className="scene-player">
      {picture}
      <div className="scene-player-bar">
        <div className="scene-player-directions">
          <span className="scene-player-label">방향</span>
          {(set?.directions ?? []).map(({ id }) => (
            <button key={id} type="button" className="btn btn-sm scene-player-dir" aria-pressed={row?.id === id}
              style={row?.id === id ? { background: '#404040', color: '#fff' } : undefined}
              onClick={() => { setDirection(id); setPlaying(false) }}>
              <span aria-hidden="true" style={{ display: 'inline-block', width: '1em' }}>{row?.id === id ? '✓' : ''}</span>
              {DIRECTION_WORDS[id]}{id === set?.baseDirection ? ' 기준' : ''}
            </button>
          ))}
        </div>
        <div className="scene-player-controls">
          <button type="button" className="btn btn-sm" disabled={!!cutWhy} onClick={() => step(-1)}>이전 컷</button>
          <button type="button" className="btn btn-sm" disabled={!!cutWhy} onClick={() => step(1)}>다음 컷</button>
          <button type="button" className="btn btn-sm scene-player-onoff" aria-pressed={playing} disabled={!!cutWhy} onClick={() => setPlaying(!playing)}>
            재생 {playing ? '켬' : '끔'}
          </button>
          <button type="button" className="btn btn-sm scene-player-onoff" aria-pressed={oneToOne} disabled={!!waitWhy} onClick={() => setOneToOne(!oneToOne)}>
            1배 보기 {oneToOne ? '켬' : '끔'}
          </button>
        </div>
        <span className="scene-player-why" title={cutWhy ?? undefined}>{status}</span>
        {(p.loaded?.error || cut?.problem) && <button type="button" className="btn btn-sm" onClick={p.reload}>렌더 다시 읽기</button>}
      </div>
      {p.overlay && <div className="scene-overlay-status">
        <span className="hint" role="status">{overlayWhy}</span>
        {(comparison?.error || before?.problem) && <button type="button" className="btn btn-sm"
          onClick={p.overlay.reload}>비교 렌더 다시 읽기</button>}
      </div>}
      {p.make ? (
        <div className="scene-player-make">
          <div>
            <p className="strong">보고 있는 그림 · {p.label}{row && cut ? ` · ${DIRECTION_WORDS[row.id]} · 컷 ${at + 1}` : ''}</p>
            <p className="hint">{p.make.why ?? '새 캐릭터의 시작할 그림 · 원본 3D 캐릭터 보관'}</p>
          </div>
          <button type="button" className={p.make.secondary ? 'btn' : 'btn-primary'} disabled={!!p.make.why || !set || !row || !cut}
            onClick={() => set && row && p.make?.onMake(set, { direction: row.id, frame: at })}>
            이 그림으로 픽셀 캐릭터 만들기
          </button>
        </div>
      ) : null}
    </div>
  )
}
