import { useState } from 'react'
import { hitOffset, type EffectFramesView, type EffectTiming, type StageFloor, type StageMotion, type StageTileset } from '../../../shared/effectStage'
import type { GameScene } from '../../../shared/gameScene'
import { cutAt, cutStartMs, sceneFoot } from '../../effects/previewScene'
import { Duration, WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import { useTimelineGesture } from '../timeline/gesture'
import { useTimelinePlayback } from '../timeline/playback'
import type { TimelineCommand, TimelineRow } from '../timeline/types'
import { EffectFloor } from './EffectFloor'
import { EffectPreviewCanvas } from './EffectWorkspaceCanvas'

const modes = ['현재', '제안', '나란히'] as const
const sum = (ms: number[]) => ms.reduce((a, b) => a + b, 0)
const limits = { minMs: 20, maxMs: 60000 }

export function useEffectTiming({ frames, timing, baseline, motion, startCut, flip, floor, tileset, scene, zoom, hash, disabled, onCommand, onNote }: {
  frames?: EffectFramesView; timing?: EffectTiming | null; baseline: number[]
  motion?: StageMotion; startCut: number; flip: boolean; floor: StageFloor; tileset?: StageTileset
  scene?: GameScene; zoom: number; hash?: string; disabled: boolean
  onCommand(cmd: TimelineCommand): void; onNote(message: string): void
}) {
  const [mode, setMode] = useState<typeof modes[number]>('나란히')
  const [playing, setPlaying] = useState(false)
  const [cursor, setCursor] = useState<number>()
  const [selection, setSelection] = useState<{ timing?: EffectTiming | null; id: string }>()
  const [target, setTarget] = useState<{ motion: StageMotion; cut: number }>()
  const [edit, setEdit] = useState<{ timing: EffectTiming; durations: number[] }>()
  const cuts = frames?.frames ?? []
  const times = timing && edit?.timing === timing ? edit.durations : cuts.map(cut => cut.durationMs)
  const save = (cmd: TimelineCommand) => {
    if (disabled || cmd.type !== 'setCutDuration') return
    if (!timing) return onCommand(cmd)
    setEdit({ timing, durations: times.map((ms, i) => cuts[i].id === cmd.cutId ? cmd.durationMs : ms) })
  }
  const gesture = useTimelineGesture(save)
  const drag = gesture.preview?.type === 'setCutDuration' ? gesture.preview : null
  const shown = times.map((ms, i) => drag?.cutId === cuts[i].id ? drag.durationMs : ms)
  const picked = selection && selection.timing === timing ? cuts.findIndex(cut => cut.id === selection.id) : -1
  const selected = picked >= 0 ? picked : (timing?.peak ?? 1) - 1
  const peak = frames?.loop ? null : picked >= 0 ? picked + 1 : timing?.peak
  const action = motion?.frames.map(f => f.durationMs) ?? []
  const match = motion && target?.motion === motion ? target.cut : motion?.hitCut
  const hit = match ? cutStartMs(action, match) : null
  const currentStart = cutStartMs(action, startCut)
  const lead = peak ? cutStartMs(shown, peak) : 0
  const start = hit !== null && peak ? Math.max(0, hit - lead) : currentStart
  const endMs = Math.max(sum(action), start + sum(shown), timing ? currentStart + sum(baseline) : 0)
  const play = useTimelinePlayback({ startMs: 0, endMs, playing: playing && !!frames, setPlaying, repeat: !!frames?.loop,
    selectedMs: Math.min(endMs - 1, cursor ?? (start + cutStartMs(shown, selected + 1))), playFromStart: true })
  if (!frames || !cuts.length) return null

  const label = timing ? edit?.timing === timing ? '수정' : '제안' : '현재'
  const seek = (ms?: number) => { setPlaying(false); setCursor(ms) }
  const { anchor, heroX } = scene
    ? sceneFoot(frames.anchor, frames.width, frames.placement === 'hit', hitOffset(motion ?? null, scene.snapshot.height), flip)
    : { anchor: frames.anchor, heroX: undefined }
  const pane = (name: string, durations: number[], offset: number) => {
    const index = cutAt(durations, play.sceneMs - offset, frames.loop ? 'loop' : 'once')
    const current = index === null ? { ...cuts[0], preview: '' } : cuts[index]
    return <div className="fxt-pane">
      <EffectFloor floor={floor} tileset={tileset} zoom={zoom} groundY={anchor.y} heroX={heroX} scene={scene} hero={!motion}>
        <EffectPreviewCanvas frames={{ ...frames, anchor }} current={current} zoom={zoom} seam={false}
          character={motion} time={play.sceneMs} flip={flip} ghosts={[]} />
      </EffectFloor>
      <b>{name} · {sum(durations)}ms</b>
    </div>
  }
  const pxPerMs = Math.min(1.2, 750 / endMs)
  const marker = hit !== null && <i className="fxt-hit" style={{ left: hit * pxPerMs }} />
  const rows: TimelineRow[] = []
  if (motion) rows.push({ id: 'motion', name: '캐릭터 참고', track: <>
    {motion.frames.map((frame, i) => <button type="button" className="fxt-cut" key={i} aria-label={`맞출 컷 ${i + 1}`}
      style={{ width: frame.durationMs * pxPerMs }} onClick={() => { setTarget({ motion, cut: i + 1 }); seek() }}>
      <img src={frame.image} alt="" />
    </button>)}{marker}
  </> })
  const row = (id: string, name: string, durations: number[], offset: number): TimelineRow => ({
    id, name: `${name} · ${sum(durations)}ms`, track: <>
      <div style={{ width: offset * pxPerMs }} />
      {cuts.map((cut, i) => {
        const canEdit = id === 'timing' && (!cut.locked || cut.pictureOnly) && !disabled && !playing
        return <div className="fxt-cut" key={cut.id} style={{ width: durations[i] * pxPerMs }}>
          <button type="button" aria-label={`${name} 컷 ${i + 1}`} title={`컷 ${i + 1} · ${durations[i]}ms`}
            aria-pressed={id === 'timing' && i === selected} onClick={() => {
              if (id !== 'timing') return seek(offset + cutStartMs(durations, i + 1))
              setSelection({ timing, id: cut.id }); seek()
            }}><img src={cut.preview} alt="" /></button>
          {canEdit && <span className="wt-cut-handle" tabIndex={0} role="slider" aria-label={`컷 ${i + 1} 시간 끌기`}
            aria-valuemin={20} aria-valuemax={60000} aria-valuenow={durations[i]}
            {...gesture.bind(delta => ({ type: 'setCutDuration', cutId: cut.id, expectedHash: hash ?? '',
              durationMs: Math.max(20, Math.min(60000, times[i] + delta)) }), 1 / pxPerMs)} />}
        </div>
      })}{marker}
    </>
  })
  if (timing) rows.push(row('base', '현재', baseline, currentStart))
  rows.push(row('timing', label, shown, start))
  const index = drag ? cuts.findIndex(cut => cut.id === drag.cutId) : selected
  const cut = cuts[index]
  return {
    times, pause: () => setPlaying(false),
    bar: <>
      {!frames.loop && <select className="input input-sm" aria-label="맞출 컷" disabled={!motion} value={match ?? 0}
        onChange={event => { if (motion) setTarget({ motion, cut: Number(event.currentTarget.value) }); seek() }}>
        <option value={0}>맞출 컷 선택</option>
        {action.map((_, i) => <option value={i + 1} key={i}>맞출 컷 {i + 1}{motion?.hitCut === i + 1 ? ' · 타격' : ''}</option>)}
      </select>}
      {timing && <div className="fx-choice">{modes.map(item => <button type="button" key={item}
        aria-pressed={mode === item} onClick={() => setMode(item)}>{item}</button>)}</div>}
    </>,
    canvas: <div className="fxt-preview">
      {timing && mode !== '제안' && pane('현재', baseline, currentStart)}
      {(!timing || mode !== '현재') && pane(label, shown, start)}
    </div>,
    palette: <div className="fxt-info">
      {!frames.loop && <><strong>{peak ? `정점 ${peak}컷 · 시작 ${start}ms` : '정점 선택'}</strong>
        <div>아래 {label} 줄에서 컷을 눌러 정점을 바꿉니다.</div></>}
      {hit !== null && <strong>맞출 때 {hit}ms{peak && lead > hit ? ` · ${lead - hit}ms 늦음` : ''}</strong>}
      {timing?.reasons.map((reason, i) => <section key={i}>
        <strong>{['예비', '정점', '잔상'][i]}</strong> {reason}
      </section>)}
      {edit?.timing && edit.timing === timing && <button type="button" className="ws-btn" onClick={() => setEdit(undefined)}>제안 시간으로 복원</button>}
    </div>,
    timeline: <WorkspaceTimeline axis={{ kind: 'time', durationMs: endMs, pxPerMs, tickMs: Math.ceil(75 / pxPerMs / 50) * 50 }}
      selection={{ cutId: cut.id, rowId: 'timing' }} rows={rows} playback={play} onSeek={seek} onCommand={onCommand}
      headAction={<>컷 {index + 1} {(cut.locked && !cut.pictureOnly) || disabled || playing ? `${shown[index]}ms` :
        <Duration key={cut.id} column={{ id: cut.id, label: `컷 ${index + 1}`, durationEdit: limits }} hash={hash ?? ''} shown={shown[index]}
          commit={(durationMs, expectedHash) => save({ type: 'setCutDuration', cutId: cut.id, durationMs, expectedHash })} onNote={onNote} />}</>} />
  }
}
