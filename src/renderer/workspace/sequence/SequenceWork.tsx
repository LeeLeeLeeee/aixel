import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorResult } from '../../../shared/editor'
import { JUMP_LIMIT, jumpPx, movedJump, type CutJump, type SequenceGame, type SequenceMotion, type Shift } from '../../../shared/sequence'
import type { StageTarget } from '../../../shared/stages'
import { gameZoom, useArea } from '../../common/pictureZoom'
import type { CharacterNavigation, WorkspaceCommand, WorkspaceCrumbMenu } from '../contract'
import { timelineSpans, useTimelinePlayback } from '../timeline/playback'
import type { TimelineSpeed } from '../timeline/types'
import { pictureShortcutBlocked, WorkspaceFrame } from '../WorkspaceFrame'
import { JumpWords } from './JumpWords'
import { boundaryCut, FIRST_LOOP, firstLine, lineCuts, loopRange, moveBlock, pickedPair, type Block, type Loop } from './line'
import { useJumps, useMotionPictures, useRoomPictures, type CutPicture } from './pictures'
import { SequenceCanvas } from './SequenceCanvas'
import { SequenceLine } from './SequenceLine'
import './sequence.css'

const STILL: Shift = { x: 0, y: 0 }
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** `before`, `after`: the draft's hash around the move, so only this very move is taken back. */
interface CutMove { kind: 'move'; stageId: string; frameId: string; by: Shift; before: string; after: string }
type Step = CutMove | { kind: 'line'; before: Block[]; after: Block[] }

interface Props {
  target: StageTarget
  /** The name of the motion that stands. */
  standing: string | undefined
  navigation: CharacterNavigation
  crumbMenus: WorkspaceCrumbMenu[]
  onLibrary: () => void
  onClose: () => void
  /** 픽셀 고치기: that cut in the editor. */
  onEdit: (stageId: string, frameId: string) => void
}

/** W201 이어 보기: motions in a line over the game's room, and moving a cut that jumps where they meet. */
export function SequenceWork({ target, standing, navigation, crumbMenus, onLibrary, onClose, onEdit }: Props): React.JSX.Element {
  const { root, assetId, stageId } = target
  const { read, show } = useMotionPictures()
  const [game, setGame] = useState<SequenceGame | null | undefined>(undefined)
  const [line, setLine] = useState<Block[]>([])
  const [loop, setLoop] = useState<Loop>({ at: 1, ...FIRST_LOOP })
  const [picked, setPicked] = useState<number | null>(null)
  /** The picked cut's drag, on the picture it was dragged from. */
  const [drag, setDrag] = useState<{ by: Shift; hash: string } | null>(null)
  const [steps, setSteps] = useState<{ done: Step[]; undone: Step[] }>({ done: [], undone: [] })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<TimelineSpeed>(0.5)
  const [roomId, setRoomId] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState<number | 'game' | null>(null)
  const [person, setPerson] = useState(STILL)
  const { ref, area } = useArea<HTMLDivElement>()
  const nextKey = useRef(10)

  useEffect(() => {
    let live = true
    window.aixelSequence.motions({ root, assetId, stageId }).then(async (found) => {
      const first = firstLine(found, stageId, standing)
      await show(found.toSorted((a, b) => Number(b.name === standing) - Number(a.name === standing)))
      if (!live) return
      setLine(first)
      // 공격 → 대기: coming back is where a motion jumps most.
      setLoop({ at: first.length - 1, ...FIRST_LOOP })
      setPlaying(true)
    }, (error: unknown) => { if (live) setNote(messageOf(error)) })
    window.aixelSequence.game({ root, assetId }).then((found) => {
      if (!live) return
      setGame(found)
      if (!found?.rooms.length) return
      setRoomId(found.rooms[0].id)
      setPerson(found.rooms[0].start)
    }, () => { if (live) setGame(null) })
    return () => {
      live = false
      void window.aixelEditor.editorClose()
    }
  }, [root, assetId, stageId])

  const { motions, pictures } = read ?? NONE
  const readJump = useJumps(pictures)
  const room = game?.rooms.find(({ id }) => id === roomId) ?? null
  const roomPictures = useRoomPictures(room)
  const cuts = lineCuts(line, motions)
  const spans = useMemo(() => timelineSpans(cuts.map(({ cut }) => ({ id: cut.id, label: '', durationMs: cut.durationMs }))), [line, motions])
  const range = loopRange(cuts, loop)
  const playback = useTimelinePlayback({
    startMs: spans[range.from]?.startMs ?? 0, endMs: spans[range.to - 1]?.endMs ?? 0,
    selectedMs: spans[picked ?? range.from]?.startMs ?? 0,
    playing, setPlaying: (next) => { setPlaying(next); if (next) pick(null) }, repeat: true, setRepeat: () => undefined, speedControl: { speed, setSpeed }
  })
  const now = picked ?? Math.max(0, spans.findIndex(({ startMs, endMs }) => startMs <= playback.sceneMs && playback.sceneMs < endMs))

  const offset = drag && picked !== null && cuts[picked]?.motion.hash === drag.hash ? drag.by : STILL
  const setOffset = (by: Shift): void => setDrag(picked === null ? null : { by, hash: cuts[picked].motion.hash })

  const pick = (index: number | null): void => {
    setPicked(index)
    setDrag(null)
    if (index !== null) setPlaying(false)
  }
  const play = (next: Loop): void => {
    pick(null)
    setLoop(next)
    setPlaying(true)
  }
  /** Shows `next` with its boundary `at` looping. */
  const showLine = (next: Block[], at: number): void => {
    setLine(next)
    play({ at: Math.max(1, Math.min(next.length - 1, at)), ...FIRST_LOOP })
  }
  const changeLine = (next: Block[], at: number): void => {
    setSteps(({ done }) => ({ done: [...done, { kind: 'line', before: line, after: next }], undone: [] }))
    showLine(next, at)
  }

  const reread = async (changed: string): Promise<void> => {
    const [found] = await window.aixelSequence.motions(target, changed)
    if (found) await show(motions.map((motion) => motion.stageId === changed ? found : motion))
  }
  /** Runs `work` on that motion's work draft, only while the draft is `expected`. Confirmed 판 stay as they are. */
  const onDraft = async (changed: string, expected: string, work: (editor: StageTarget) => Promise<EditorResult>): Promise<string | null> => {
    setBusy(true)
    setNote(null)
    try {
      const editor = { root, assetId, stageId: changed }
      const opened = await window.aixelEditor.openEditor(editor)
      if (!opened.ok) throw new Error(opened.error)
      if (opened.view.docHash !== expected) throw new Error('다른 곳에서 고친 동작이라 새로 읽었습니다. 다시 옮겨 주세요.')
      const result = await work(editor)
      if (!result.ok) throw new Error(result.error)
      return result.view.docHash
    } catch (error) {
      setNote(messageOf(error))
      return null
    } finally {
      await reread(changed).catch((error: unknown) => setNote(messageOf(error)))
      setDrag(null)
      setBusy(false)
    }
  }
  const moveCut = async (by: Shift): Promise<void> => {
    const cut = picked === null ? undefined : cuts[picked]
    if (!cut || busy || !by.x && !by.y) return
    const { stageId: changed, hash } = cut.motion
    setOffset(by)
    // The line may be edited while this is saved: the move keeps its turn among the steps.
    const turn = steps.done.length
    const after = await onDraft(changed, hash, (editor) => window.aixelEditor.editorAct(editor,
      { type: 'translateFrame', frameId: cut.cut.id, dx: by.x, dy: by.y, expectedHash: hash }))
    if (after) setSteps(({ done }) => ({ done: done.toSpliced(turn, 0, { kind: 'move', stageId: changed, frameId: cut.cut.id, by, before: hash, after }), undone: [] }))
  }
  const travel = async (back: boolean): Promise<void> => {
    const step = (back ? steps.done : steps.undone).at(-1)
    if (!step || busy) return
    const go = (): void => setSteps(({ done, undone }) => back
      ? { done: done.slice(0, -1), undone: [...undone, step] } : { done: [...done, step], undone: undone.slice(0, -1) })
    if (step.kind === 'line') {
      go()
      return showLine(back ? step.before : step.after, loop.at)
    }
    const after = await onDraft(step.stageId, back ? step.after : step.before, back ? window.aixelEditor.editorUndo : window.aixelEditor.editorRedo)
    if (after) return go()
    // The draft went on elsewhere: this screen's older moves of it can no longer be taken back here.
    const other = (one: Step): boolean => one.kind === 'line' || one.stageId !== step.stageId
    setSteps(({ done, undone }) => ({ done: done.filter(other), undone: undone.filter(other) }))
  }
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z' || pictureShortcutBlocked(event)) return
      event.preventDefault()
      void travel(!event.shiftKey)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const pair = picked === null ? null : pickedPair(cuts, picked)
  /** The jump over `pair` as it is on the screen, the cut being dragged included. */
  const jumpOver = ([from, to]: [number, number]): CutJump | null => {
    const jump = cuts[from] && cuts[to] ? readJump(cuts[from], cuts[to]) : null
    if (!jump || picked === null) return jump
    return movedJump(jump, to === picked ? offset : from === picked ? { x: -offset.x, y: -offset.y } : STILL)
  }
  const first = boundaryCut(cuts, loop.at)
  const looked: [number, number] | null = pair ?? (picked === null && !loop.all && first > 0 ? [first - 1, first] : null)
  const jump = looked && jumpOver(looked)
  const flashing = playback.playing && now === first && playback.sceneMs - spans[first].startMs < 450 * speed
  const saved = picked === null ? STILL : steps.done.reduce((sum, step) => step.kind === 'move' && step.frameId === cuts[picked]?.cut.id
    ? { x: sum.x + step.by.x, y: sum.y + step.by.y } : sum, STILL)
  const moved = { x: saved.x + offset.x, y: saved.y + offset.y }

  const { times, zoom: gameSize } = game && !game.screen ? { times: 1, zoom: 1 / devicePixelRatio } : gameZoom(undefined, game?.screen ?? undefined)
  // Opens no smaller than 2배, where a jump can be seen and a cut dragged; the game's own size stays a choice.
  const zoomPick = zoomed ?? (gameSize < 2 ? 2 : 'game')
  const zoom = zoomPick === 'game' ? gameSize : zoomPick
  const current = cuts[now]
  const picture = current && pictures.get(current.cut.preview)
  const other = pair && picked !== null ? cuts[pair[0] === picked ? pair[1] : pair[0]] : null
  const nameOf = (at: number): string => `${cuts[at].motion.name} ${cuts[at].n + 1}`
  const bad = !!jump && [jump.foot, jump.body, jump.head].some((part) => (jumpPx(part) ?? 0) > JUMP_LIMIT)

  const travelWhy = (list: Step[], none: string): string | null => busy ? '저장 중' : list.length ? null : none
  const undo: WorkspaceCommand = { id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: travelWhy(steps.done, '되돌릴 편집 없음'), run: () => void travel(true) }
  const redo: WorkspaceCommand = { id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: travelWhy(steps.undone, '다시 할 편집 없음'), run: () => void travel(false) }
  const roomWhy = game === undefined ? '게임 방 읽는 중' : game?.rooms.length ? null : '이 캐릭터를 보낼 게임의 방을 찾지 못했습니다'

  return <WorkspaceFrame {...navigation} root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }]} crumbMenus={crumbMenus}
    state={busy ? '저장 중' : steps.done.some(({ kind }) => kind === 'move') ? '옮긴 컷은 작업본에 있습니다. 동작 화면에서 확정하세요' : ''}
    next={null} tools={null} palette={null} checks={null} note={note} undo={undo} redo={redo}
    info={current ? `${current.motion.width} × ${current.motion.height}${room ? ` · ${game!.name}` : ''}` : ''}
    canvasBar={{
      controls: <>
        <select className="ws-input" aria-label="뒤에 깔 방" title={roomWhy ?? '뒤에 깔 방'} disabled={!!roomWhy} value={roomId ?? ''} onChange={(event) => {
          const next = game?.rooms.find(({ id }) => id === event.target.value)
          setRoomId(next?.id ?? null)
          setPerson(next?.start ?? STILL)
        }}>
          {game?.rooms.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          <option value="">방 없음</option>
        </select>
        <select className="ws-input" aria-label="확대" title="확대" value={zoomPick} onChange={(event) => setZoomed(Number(event.target.value) || 'game')}>
          <option value="game">게임 배율 · {times}배</option>
          {[2, 3, 4, 6].map((n) => <option key={n} value={n}>{n}배</option>)}
        </select>
      </>,
      displays: [
        { id: 'all', label: '처음부터 끝까지', on: loop.all, run: () => play({ ...loop, all: !loop.all }) },
        { id: 'sequence', label: '이어 보기', on: true, disabledWhy: busy ? '저장 중' : null, run: onClose }
      ]
    }}
    canvas={<div className="sq-stage" ref={ref}>
      {!read && <p className="hint sq-wait">{note ? `동작 읽기 실패 · ${note}` : '동작 읽는 중'}</p>}
      {current && picture && area && <SequenceCanvas key={roomId ?? ''} room={room} roomPictures={roomPictures} area={area} zoom={zoom} person={person} setPerson={setPerson}
        shown={current} picture={picture}
        fixing={picked === null ? null : { neighbour: other && pictures.get(other.cut.preview) || null, other, offset }}
        mark={looked && jump && (picked !== null || flashing) ? { from: cuts[looked[0]], jump, offset: looked[0] === picked ? offset : STILL } : null}
        onOffset={(by) => { if (!busy) setOffset(by) }} onMoved={(by) => void moveCut(by)} />}
      {looked && <div className="sq-pill sq-say" data-bad={bad || undefined} role="status">
        {nameOf(looked[0])} → {nameOf(looked[1])} <span><JumpWords jump={jump} /></span>{jump && (jump.foot || jump.body || jump.head) ? 'px' : ''}
      </div>}
      {picked !== null && current && <div className="sq-pill sq-fix" role="group" aria-label="컷 맞추기">
        <span>{current.motion.name} 컷 {current.n + 1}{pair && ` · 끌어서 푸른 ${pair[0] === picked ? '다음' : '앞'} 컷에 맞추세요`}
          {(moved.x || moved.y) ? ` · 옮긴 거리 ${moved.x}, ${moved.y}px` : ''}</span>
        <button type="button" className="ws-btn" disabled={busy || !saved.x && !saved.y} onClick={() => void moveCut({ x: -saved.x, y: -saved.y })}>원래대로</button>
        <button type="button" className="ws-btn" disabled={busy} title="자세가 달라 남는 차이는 픽셀로 고칩니다"
          onClick={() => onEdit(current.motion.stageId, current.cut.id)}>픽셀 고치기</button>
        <button type="button" className="ws-btn sq-again" disabled={busy} onClick={() => play(loop)}>다시 재생</button>
      </div>}
    </div>}
    timeline={read && <SequenceLine motions={motions} pictures={pictures} line={line} loop={loop} picked={picked} now={now} playback={playback}
      jump={(at) => { const cut = boundaryCut(cuts, at); return cut > 0 ? jumpOver([cut - 1, cut]) : null }}
      onAdd={(added, at) => changeLine(line.toSpliced(at, 0, { key: nextKey.current++, stageId: added }), at || 1)}
      onMove={(from, to) => { const next = moveBlock(line, from, to); if (next.some((block, i) => block !== line[i])) changeLine(next, next.indexOf(line[from]) || 1) }}
      onRemove={(at) => changeLine(line.toSpliced(at, 1), at)}
      onLoop={(next) => { pick(null); setLoop(next) }}
      onBoundary={(at) => play({ at, ...FIRST_LOOP })}
      onPick={(index) => { if (!busy) pick(index) }} />} />
}

const NONE: { motions: SequenceMotion[]; pictures: ReadonlyMap<string, CutPicture> } = { motions: [], pictures: new Map() }
