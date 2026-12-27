import { useEffect, useId, useRef, useState } from 'react'
import { gameLabel } from '../../shared/stages'
import { SET_PHASE_LABELS, setSentText, type SetSent } from '../../shared/effectSets'
import type { EffectSendEntry, EffectSendOutcome, EffectSendRow, LayeredEffectSendInfo } from '../../shared/api'
import { useProfileRefresh } from '../useFocus'
import './effectSend.css'

interface EffectSendDialogProps {
  root: string
  setId?: string
  title: string
  summary?: string
  entries: EffectSendEntry[]
  defaultGameId?: string | null
  gameCheck?: ReturnType<typeof useEffectSendGame>
  /** W65: a set's last sent bundle (`setId` only): the dialog says it, and a set send fills every row with 「보냄」. */
  setSent?: SetSent | null
  onClose: () => void
  onEdit: (assetId: string) => void
  onSent?: () => void
}

const entryKey = ({ assetId, version }: EffectSendEntry) => `${assetId}:${version}`
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const issueLabel = (level: EffectSendRow['issues'][number]['level']) => level === 'block' ? '고칠 것 · 보내기를 막음' : '알림'
const CHECK_LABELS: Readonly<Record<LayeredEffectSendInfo['checks'][number]['level'], string>> = { pass: '통과', changed: '바뀜', note: '알림' }

/** M38: what a layered effect sends, by layer name: 「그림 시트 3장 (원 문양, 빛 띠) + 값 층 2 (불똥, 연기)」. */
function layeredShape({ sheets, values }: LayeredEffectSendInfo): string {
  const parts = [
    sheets.length ? `그림 시트 ${sheets.length}장 (${sheets.map(({ name, frameCount }) => `${name} ${frameCount}컷`).join(', ')})` : '',
    values.length ? `값 층 ${values.length} (${values.join(', ')})` : ''
  ].filter(Boolean)
  return parts.join(' + ') || '보낼 레이어 없음'
}

function layeredCheckItems(row: EffectSendRow): React.JSX.Element[] {
  return (row.layered?.checks ?? []).map(({ level, text, pictures }) => <li key={`${entryKey(row)}:${text}`} className={level === 'changed' ? 'hint-warn' : ''}>
    <strong>{CHECK_LABELS[level]}</strong> · {row.name} · {text}
    {pictures?.length ? <details className="effect-send-changed">
      <summary>바뀐 픽셀 보기</summary>
      <p className="hint"><span className="swatch" style={{ backgroundColor: '#ff00ff' }} aria-hidden="true" /> 바뀐 픽셀</p>
      {pictures.map(({ name, picture }) => <figure key={name}><img src={picture} alt={`${name} 바뀐 픽셀`} /><figcaption>{name}</figcaption></figure>)}
    </details> : null}
  </li>)
}

async function readGames(root: string) {
  const result = await window.aixelStageSetup.listProfiles(root)
  if (!result.ok) throw new Error(result.error)
  const ids = result.profiles.flatMap(({ gameId }) => gameId ? [gameId] : [])
  const labels = Object.fromEntries(result.profiles.flatMap((profile) => profile.gameId ? [[profile.gameId, gameLabel(profile)]] : []))
  return { ids, labels }
}

function selectGame(ids: string[], preferred?: string | null): string | null {
  if (preferred === null) return null
  return preferred && ids.includes(preferred) ? preferred : ids[0] ?? null
}

export function useEffectSendGame(root: string | null, defaultGameId?: string | null) {
  const refresh = useProfileRefresh(root)
  const [choice, select] = useState<string | null>()
  const [read, setRead] = useState<{ root: string; revision: number; games: Awaited<ReturnType<typeof readGames>> } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!root) return
    let live = true
    void readGames(root).then((games) => {
      if (!live) return
      setRead({ root, revision: refresh, games })
      setError(null)
    }).catch((reason: unknown) => { if (live) setError(messageOf(reason)) })
    return () => { live = false }
  }, [root, refresh])
  const current = read?.root === root ? read : null
  const selected = current ? selectGame(current.games.ids, choice === undefined ? defaultGameId : choice) : null
  return { games: current?.games, revision: current?.revision ?? null, selected, select, error }
}

export function EffectSendTodo({ root, assetId, version, defaultGameId }: EffectSendEntry & {
  root: string; defaultGameId?: string | null
}): React.JSX.Element | null {
  const [row, setRow] = useState<EffectSendRow | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setRow(null)
    setError(null)
    void readGames(root)
      .then(({ ids }) => window.aixelExport.inspectEffects(root, [{ assetId, version }], selectGame(ids, defaultGameId)))
      .then(([result]) => { if (live) setRow(result ?? null) })
      .catch((reason: unknown) => { if (live) setError(messageOf(reason)) })
    return () => { live = false }
  }, [root, assetId, version, defaultGameId])
  if (error) return <details><summary>보내기 전 검사 실패</summary><p className="hint hint-warn">{error}</p></details>
  if (row?.assetId !== assetId || row.version !== version || !row.issues.length) return null
  return <ul className="effect-send-issues">
    {row.issues.map(({ level, text }) => <li key={text} className={level === 'block' ? 'hint-warn' : 'hint'}>
      <strong>{issueLabel(level)}</strong> · {text}
    </li>)}
  </ul>
}

/** `again` (W60m, audit-w60k 하 1): the effect went to the game before, so a skill may already have it attached. */
export function EffectSendNext({ showInstall = true, again = false }: { showInstall?: boolean; again?: boolean }): React.JSX.Element {
  return <ol className="effect-send-next">
    {showInstall ? <li>game-workbench · 「aixel에서 가져오기」</li> : null}
    <li>{again ? '스킬에 붙인 이펙트는 가져오면 새 판으로 바뀝니다. 처음 붙일 때는 스킬 화면에서 고릅니다.' : '스킬 화면 · 이펙트 붙이기'}</li>
  </ol>
}

export function EffectSendDialog({ root, setId, title, summary, entries, defaultGameId, gameCheck, setSent, onClose, onEdit, onSent }: EffectSendDialogProps): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const localGameCheck = useEffectSendGame(gameCheck ? null : root, defaultGameId)
  const { games, selected: gameId, select: setGameId, revision, error: gameError } = gameCheck ?? localGameCheck
  const [rows, setRows] = useState<EffectSendRow[] | null>(null)
  const [sendError, setError] = useState<{ label: string; detail: string } | null>(null)
  const error = gameError ? { label: '게임 프로필을 읽지 못했습니다', detail: gameError } : sendError
  const [folderError, setFolderError] = useState<string | null>(null)
  const [outcomes, setOutcomes] = useState<Record<string, EffectSendOutcome>>({})
  const [busy, setBusy] = useState(false)
  const [justSent, setJustSent] = useState(false)
  const [done, setDone] = useState(false)
  const list = JSON.stringify(entries)
  const previous = setId && (!gameId || gameId === defaultGameId) ? setSent : null
  const removed = previous?.changes?.filter(change => !change.ref)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    if (revision === null || gameError || done) return
    let live = true
    setRows(null)
    setError(null)
    const pinned = JSON.parse(list) as EffectSendEntry[]
    void window.aixelExport.inspectEffects(root, pinned, gameId).then((result) => {
      if (live) setRows(result)
    }).catch((reason: unknown) => { if (live) setError({ label: '보내기 전 검사 실패', detail: messageOf(reason) }) })
    return () => { live = false }
  }, [root, list, gameId, revision, gameError, done])

  const pending = rows?.filter((row) => !row.alreadySent && outcomes[entryKey(row)]?.state !== 'sent' && outcomes[entryKey(row)]?.state !== 'skipped') ?? []
  // A set bundle carries every member again (sent before or not), so every row is checked and none is skipped.
  const blocked = (setId ? rows ?? [] : pending).some((row) => row.issues.some(({ level }) => level === 'block'))
  const sendCount = setId ? rows?.length ?? 0 : pending.length
  const canSend = !busy && !done && !gameError && !blocked && sendCount > 0
  const sent = justSent || Object.values(outcomes).some(({ state }) => state === 'sent')
  const archivedAssets = new Set<string>()
  if (!setId) {
    for (const row of rows ?? []) {
      const state = outcomes[entryKey(row)]?.state
      if (row.alreadySent || state === 'sent' || state === 'skipped') archivedAssets.add(row.assetId)
    }
  }
  const failed = Object.values(outcomes).some(({ state }) => state === 'failed')
  const sendLabel = busy ? '보내는 중' : done && failed ? (sent ? '일부 보냄' : '보내기 실패') : done ? '보냄' : '게임에 보내기'
  const readiness = error ? error.label : !rows ? '보내기 전 검사 중' : blocked ? '보낼 수 없음'
    : sendCount ? `보낼 수 있음 · ${sendCount}개` : '보낼 새 판 없음'
  const hasIssues = rows?.some((row) => row.issues.length)
  const hasLayeredChecks = rows?.some((row) => row.layered?.checks.length)
  const openArchive = async () => {
    const assetId = setId ?? (archivedAssets.size === 1 ? archivedAssets.values().next().value : undefined)
    const result = await window.aixelExport.openFolder({ root, assetId, gameId: assetId ? gameId : undefined, effectSet: !!setId })
      .catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
    setFolderError(result.ok ? null : result.error)
  }
  const send = async () => {
    if (!canSend) return
    setBusy(true)
    if (setId) {
      setError(null)
      const outcome = await window.aixelExport.sendEffectSet(root, setId, entries, gameId)
        .catch((reason: unknown): EffectSendOutcome => ({ state: 'failed', error: messageOf(reason) }))
      setBusy(false)
      if (outcome.state === 'failed') {
        setError({ label: '묶음을 보내지 못했습니다', detail: outcome.error })
        return
      }
      setJustSent(true)
      setDone(true)
      onSent?.()
      return
    }
    let sentAny = false
    for (const { assetId, version } of pending) {
      const outcome = await window.aixelExport.sendEffect(root, { assetId, version }, gameId)
        .catch((reason: unknown): EffectSendOutcome => ({ state: 'failed', error: messageOf(reason) }))
      setOutcomes((old) => ({ ...old, [entryKey({ assetId, version })]: outcome }))
      if (outcome.state === 'sent') sentAny = true
    }
    setDone(true)
    setBusy(false)
    if (sentAny) onSent?.()
  }
  const edit = (assetId: string) => {
    onClose()
    onEdit(assetId)
  }

  return <dialog ref={dialog} className="effect-send" aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault()
    if (!busy) onClose()
  }}>
    <h2 id={heading}>게임에 보내기 · {title}</h2>
    {summary ? <p className="hint">{summary}</p> : null}
    <label className="effect-send-game">받는 게임
      <select value={gameId ?? ''} disabled={!games || !!gameError || busy} onChange={(event) => {
        const selected = event.target.value || null
        if (selected === gameId) return
        setRows(null)
        setOutcomes({})
        setJustSent(false)
        setDone(false)
        setFolderError(null)
        setGameId(selected)
      }}>
        <option value="">게임 프로필 없음</option>
        {games?.ids.map((id) => <option key={id} value={id}>{games.labels[id]}</option>)}
      </select>
    </label>
    <p className="hint">검사 범위 · 팔레트·캐릭터 키</p>
    <p className="hint" role="status">{busy || done ? sendLabel : readiness}</p>
    <h3>{setId ? '보낼 스킬 그림 묶음' : '보낼 이펙트'}</h3>
    {error ? <details><summary>실패 상세</summary><p className="hint hint-warn">{error.detail}</p></details> : null}
    {!justSent && (setId ? previous?.current : !!rows?.length && rows.every(row => row.alreadySent)) && <p className="hint">달라진 판 없음</p>}
    {!justSent && removed?.map(({ phase }) => <strong key={phase} className="send-changed">{SET_PHASE_LABELS[phase]} 제외 </strong>)}
    {rows?.length ? <ul className="effect-send-rows" aria-live="polite">{rows.map((row) => {
      const key = entryKey(row)
      const outcome = outcomes[key]
      const skipped = !setId && (row.alreadySent || outcome?.state === 'skipped')
      const state = justSent || outcome?.state === 'sent' ? '보냄'
        : skipped ? '이미 보냄 · 건너뜀' : outcome?.state === 'failed' ? '못 보냄' : '보낼 예정'
      const sheet = row.sheet
      const newer = row.latestVersion !== null && row.latestVersion > row.version
      const changed = previous?.changes?.filter(({ ref }) => ref?.assetId === row.assetId && ref.version === row.version).map(change => SET_PHASE_LABELS[change.phase])
      const title = `${row.name} ${row.version}판`
      return <li key={key}>
        <div>{changed?.length && !justSent ? <strong className="send-changed">{changed.join('·')} · {title}</strong> : setId ? <span>{title}</span> : <strong>{title}</strong>}
          <span>{state}</span>
        </div>
        {sheet ? <p className="hint">
          그림 시트 · {sheet.frameWidth}×{sheet.frameHeight} · {sheet.frameCount}장 · {sheet.durations[0]}ms{sheet.durations.some((ms) => ms !== sheet.durations[0]) ? '부터' : ''}{sheet.loop ? ' · 반복' : ''}
        </p> : row.layered ? <p className="hint">{layeredShape(row.layered)}</p> : row.valueEffect ? <p className="hint">이펙트 층의 값</p> : null}
        {newer ? <p className="effect-send-newer">
          <span>새 {row.latestVersion}판 있음{skipped || outcome || justSent ? '' : ` · 보낼 판 ${row.version}판`}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => edit(row.assetId)}>편집</button>
        </p> : null}
        {!skipped && !justSent && outcome?.state !== 'sent' && row.newerPublishedVersion !== null
          ? <p className="hint">주의 · 현재 보낸 {row.newerPublishedVersion}판보다 이전 판</p> : null}
        {outcome?.state === 'failed' ? <details><summary>보내기 실패 상세</summary><p className="hint hint-warn">{outcome.error}</p></details> : null}
      </li>
    })}</ul> : null}
    {rows && (hasIssues || hasLayeredChecks) ? <section aria-label="보내기 전 검사">
      <h3>보내기 전 검사</h3>
      {hasIssues ? <ul className="effect-send-issues">
        {rows.flatMap((row) => row.issues.map((issue) => <li key={`${entryKey(row)}:${issue.text}`} className={issue.level === 'block' ? 'hint-warn' : ''}>
          <strong>{issueLabel(issue.level)}</strong> · {row.name} · {issue.text}
          {issue.level === 'block' && row.latestVersion !== null
            ? <button type="button" className="btn btn-sm" disabled={busy} onClick={() => edit(row.assetId)}>편집</button> : null}
        </li>))}
      </ul> : null}
      {hasLayeredChecks ? <ul className="effect-send-issues" aria-label="레이어 이펙트 검사">
        {rows.flatMap(layeredCheckItems)}
      </ul> : null}
    </section> : null}
    <div className="effect-send-actions">
      <button type="button" className="btn" disabled={busy} onClick={onClose}>{done || (rows && !sendCount) ? '닫기' : '취소'}</button>
      <button type="button" className="btn-primary" style={{ minWidth: 120 }} disabled={!canSend} onClick={() => void send()}>{sendLabel}</button>
    </div>
    {sent || archivedAssets.size > 0 ? <div>
      <button type="button" className="btn btn-sm" onClick={() => void openArchive()}>보관함에서 보기</button>
      {folderError ? <details><summary>보관함을 열지 못했습니다</summary><p className="hint">{folderError}</p></details> : null}
      {setId ? <p className="hint">game-workbench · 「aixel에서 가져오기」 → 스킬 화면 · 「묶음 붙이기」</p>
        : <EffectSendNext again={!!rows?.length && rows.every((row) => row.sentBefore)} />}
    </div> : setId && setSent && gameId === defaultGameId ? <p className="hint" data-testid="set-sent-before">묶음 {setSentText(setSent)} · 다시 보내면 {setSent.exportVersion + 1}번째</p> : null}
  </dialog>
}
