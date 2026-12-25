import { useCallback, useEffect, useRef, useState } from 'react'
import { movementTrail, TRAIL_KIND_WORDS, trailWords, type TrailAction, type TrailKind, type TrailResult, type TrailView } from '../../../../shared/trail'
import { pictureShortcutBlocked, WorkspaceFrame } from '../../WorkspaceFrame'
import type { CharacterNavigation, WorkspaceCommand } from '../../contract'
import { mapWords } from '../../../stage/words'
import { TrailCut, useTrailCut } from './TrailCut'
import { TrailJoin } from './TrailJoin'
import { TrailMove } from './TrailMove'
import { TrailRig, useTrailRig } from './TrailRig'
import { WalkJoin } from './WalkJoin'
import { WalkMove } from './WalkMove'
import './trail.css'

type Mode = 'cut' | 'join' | 'move'
const MODES: readonly Mode[] = ['cut', 'join', 'move']
const MODE_WORDS: Record<TrailKind, Record<Mode, string>> = {
  snake: { cut: '그림 나누기', join: '붙이기', move: '움직여 보기' }, walk: { cut: '그림 나누기', join: '다리 놓기', move: '움직여 보기' }
}
const KINDS: readonly TrailKind[] = ['snake', 'walk']

/** Asked of the newest reading, so quick presses follow one another instead of being refused as out of date. */
export type TrailAct = (make: (view: TrailView) => TrailAction | null) => Promise<boolean>

const failed = (reason: unknown): TrailResult => ({ ok: false, error: reason instanceof Error ? reason.message : String(reason) })

/** W219 이동 방식: the three parts of a snake, or (W222) of a body on legs, are cut, joined and tried on the picture itself. */
export function TrailStep({ root, assetId, navigation, onLibrary, send, onSaved, onSend }: {
  root: string
  assetId: string
  navigation: CharacterNavigation
  onLibrary: () => void
  /** The send box beside the picture, for a character without the step map. */
  send: { side: React.ReactNode; next: WorkspaceCommand } | null
  onSaved: () => void
  onSend: () => void
}): React.JSX.Element {
  const [view, setView] = useState<TrailView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('cut')
  const newest = useRef<TrailView | null>(null)
  const line = useRef<Promise<unknown>>(Promise.resolve())

  const take = useCallback((result: TrailResult): boolean => {
    setError(result.ok ? null : result.error)
    if (!result.ok) return false
    newest.current = result.view
    setView(result.view)
    return true
  }, [])
  useEffect(() => {
    let left = false
    void window.aixelTrail.open({ root, assetId }).catch(failed).then((result) => {
      if (left || !take(result) || !result.ok) return
      const { doc } = result.view
      setMode(!doc.parts.head || !doc.parts.body || !doc.parts.tail ? 'cut' : movementTrail(doc) ? 'move' : 'join')
    })
    return () => { left = true }
  }, [root, assetId, take])

  const act = useCallback<TrailAct>((make) => {
    const step = line.current.then(async () => {
      const action = newest.current && make(newest.current)
      return !!action && take(await window.aixelTrail.act({ root, assetId }, action).catch(failed))
    })
    line.current = step
    return step
  }, [root, assetId, take])

  const cut = useTrailCut(view, act)
  const rig = useTrailRig(view, act, cut.rig)
  const doc = view?.doc
  const ready = !!doc?.parts.head && !!doc.parts.body && !!doc.parts.tail
  const kind = doc?.kind ?? 'snake'
  const words = trailWords(kind)
  const modeWords = MODE_WORDS[kind]
  const trail = doc ? movementTrail(doc) : null
  const joins = doc?.kind === 'snake' ? Number(doc.joined.head) + Number(doc.joined.tail) : 0
  const many = !doc ? '' : doc.kind === 'walk' ? `다리 ${doc.legs.length}` : `몸통 ${doc.count}`
  const shown: Mode = mode === 'move' && !trail ? 'join' : mode
  const now: Mode = shown === 'join' && !ready ? 'cut' : shown
  const locked: Record<Mode, string | null> = {
    cut: null, join: ready ? null : `먼저 그림을 ${kind === 'walk' ? '몸통, 윗다리, 아랫다리로' : '머리, 몸통, 꼬리로'} 나눠 주세요`, move: trail ? null : '머리와 꼬리를 몸통에 붙여 주세요'
  }
  const undo: WorkspaceCommand = { id: 'undo', label: mapWords.undo, key: '⌘Z', disabledWhy: view?.undo ? null : '되돌릴 것 없음', run: () => void act(({ hash }) => ({ kind: 'undo', hash })) }
  const redo: WorkspaceCommand = { id: 'redo', label: mapWords.redo, key: '⇧⌘Z', disabledWhy: view?.redo ? null : '다시 할 것 없음', run: () => void act(({ hash }) => ({ kind: 'redo', hash })) }
  const keys = useRef({ undo, redo })
  keys.current = { undo, redo }
  useEffect(() => {
    const press = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' || pictureShortcutBlocked(event)) return
      event.preventDefault()
      const command = event.shiftKey ? keys.current.redo : keys.current.undo
      if (!command.disabledWhy) command.run()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])

  const blocked = view?.issues.find(({ block }) => block)
  const next: WorkspaceCommand | null = !view ? null
    : now === 'cut' && rig ? !rig.changed && ready ? { id: 'trail-join', label: `${modeWords.join} →`, run: () => setMode('join') }
      : { id: 'trail-reuse', label: '이 부위로 만들기', disabledWhy: rig.missing && `${words[rig.missing]}로 쓸 부위를 그림에서 눌러 주세요`,
        run: () => void rig.apply().then((ok) => ok && setMode('join')) }
    : now === 'cut' ? cut.applied || (ready && !cut.pending) ? { id: 'trail-join', label: `${modeWords.join} →`, run: () => setMode('join') }
      : { id: 'trail-cut', label: '이대로 나누기', run: () => void cut.apply().then((ok) => ok && setMode('join')) }
      : now === 'join' ? { id: 'trail-move', label: '움직여 보기 →', disabledWhy: locked.move, run: () => setMode('move') }
        : view.confirmed ? { id: 'trail-send', label: '게임에 보내기', run: onSend }
          : { id: 'trail-confirm', label: '확정', disabledWhy: blocked?.text ?? null, run: () => void act(({ hash }) => ({ kind: 'confirm', hash })).then((ok) => ok && onSaved()) }
  const state = !view ? error ? '읽기 실패' : '읽는 중'
    : now === 'cut' ? (rig ? ready && !rig.changed : cut.applied) ? '나눔' : '나누기 전'
      : now === 'join' ? kind === 'walk' ? many : `${joins} / 2 연결`
        : view.confirmed ? `${view.version}판 확정 · ${many}` : `작업본 · ${many}`
  const stale = view?.behind.some(({ reason }) => reason !== 'gone')

  return <WorkspaceFrame {...navigation} root={root} crumbs={[{ label: mapWords.library, onClick: onLibrary }]} state={state} next={send?.next ?? next} side={send?.side}
    tools={null} palette={null} info="" showCanvasBackground undo={undo} redo={redo} note={error ?? undefined}
    checks={(view?.issues ?? []).map(({ id, text, block }) => ({ id, level: block ? 'block' as const : 'warn' as const, label: text, where: '' }))}
    onCheck={({ id }) => setMode(/^(missing|empty|behind)-/.test(id) ? 'cut' : 'join')}
    bar={<>
      {view && now === 'cut' && <div className="wa-seg" role="group" aria-label="이동 방식">{KINDS.map((to) => <button key={to} type="button" aria-pressed={kind === to}
        onClick={() => { if (to !== kind) void act(({ hash }) => ({ kind: 'kind', hash, to })) }}>{TRAIL_KIND_WORDS[to]}</button>)}</div>}
      <div className="wa-seg" role="group" aria-label="보기">{MODES.map((id) => <button key={id} type="button" aria-pressed={now === id}
        disabled={!!locked[id]} title={locked[id] ?? undefined} onClick={() => setMode(id)}>{modeWords[id]}</button>)}</div>
      {view && now === 'cut' && cut.bar}
      {now === 'cut' && rig?.bar}
      {now === 'join' && joins > 0 && <button type="button" className="ws-btn" onClick={() => void act(({ hash, doc: now }) => now.kind === 'snake'
        ? { kind: 'edit', hash, doc: { count: now.count, joined: { head: false, tail: false }, points: {} } } : null)}>모두 떼기</button>}
      {stale && <button type="button" className="ws-btn" onClick={() => void act(({ hash }) => ({ kind: 'refresh', hash }))}>최신 그림으로 다시 만들기</button>}
    </>}
    canvas={<div className="trail-stage">
      {view && now === 'cut' && (rig ? <TrailRig work={rig} /> : <TrailCut cut={cut} />)}
      {view && now === 'join' && (view.doc.kind === 'walk' ? <WalkJoin doc={view.doc} camera={view.camera} images={view.images} act={act} /> : <TrailJoin doc={view.doc} images={view.images} act={act} />)}
      {view && trail && now === 'move' && (trail.kind === 'walk' ? <WalkMove trail={trail} camera={view.camera} images={view.images} /> : <TrailMove trail={trail} camera={view.camera} images={view.images} act={act} />)}
      {!view && error && <p className="note" role="alert">{error}</p>}
    </div>} />
}
