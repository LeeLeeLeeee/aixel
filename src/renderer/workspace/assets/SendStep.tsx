import { useCallback, useEffect, useRef, useState } from 'react'
import {
  EXPORT_MARKS_RECOVERY_FAILED, EXPORT_PLAN_CHANGED, PALETTE_OUTSIDE, STAND_MISSING,
  type ExportPreview, type ExportPreviewRow
} from '../../../shared/exportPreview'
import { isGameMotionName, type GameMotionUse } from '../../../shared/gameMotionNames'
import { UNKNOWN_HAND_SIDE_NOTE } from '../../../shared/heldArm'
import type { AssetFinishView } from '../../../shared/stages'
import { CharacterStageFrame } from '../../stage/CharacterStageFrame'
import { FinishSetting } from '../../stage/FinishSetting'
import { OldMotionsAsk, OmittedMotionsAsk } from '../../stage/OldMotionsAsk'
import { rememberSentGame, useSendGame } from '../../stage/useSendGameName'
import { useSendOnce } from '../../stage/useSendOnce'
import { blockerLabel, compareFacts, sendActionKind, sentBlocker, sourceLabel, type SendAttempt } from '../../stage/tasks/SendTask'
import { TaskCompareBar, TaskPicture, taskCompareLine, useTaskCompare, useTaskDiff } from '../../stage/tasks/TaskCompare'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'
import { SendPaletteIssues } from './CharacterPaletteFix'
import { BackMotionWarning } from './SendBox'
import type { Direction } from '../../../shared/rig'
import { TrailSend } from './trail/TrailSend'
import { WeaponFilling } from './WeaponFilling'
import './sendStep.css'

const messageOf = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason)
const failed = (reason: unknown) => ({ ok: false as const, error: messageOf(reason) })
// The main process checks these same versions again under the export lock.
const planKey = (preview: ExportPreview) => JSON.stringify([preview.baseVersion, preview.expectedVersions, preview.blockers])

function planChange(before: ExportPreview, after: ExportPreview): string {
  const previous = before.expectedVersions
  const current = after.expectedVersions
  if (previous.targetProfile?.gameId !== current.targetProfile?.gameId || previous.targetProfile?.version !== current.targetProfile?.version) {
    return '받는 게임과 그 설정을 확인한 뒤 다시 보내 주세요.'
  }
  if (before.baseVersion !== after.baseVersion || previous.baseStageId !== current.baseStageId) {
    return '새 기준 판을 확인한 뒤 다시 보내 주세요.'
  }
  if (previous.settingsHash !== current.settingsHash) return '몸 설정과 마무리를 확인한 뒤 다시 보내 주세요.'
  return '보낼 판과 빠지는 동작을 확인한 뒤 다시 보내 주세요.'
}

const gameUses: ReadonlyArray<readonly [GameMotionUse, string]> = [
  ['idle', '대기'], ['walk', '이동'], ['attack', '공격'], ['shoot', '쏘기']
]

export function GameConnection({ preview }: { preview: ExportPreview }): React.JSX.Element {
  const rows = preview.rows.filter(row => !row.exclusion)
  const motions = rows.filter(row => row.kind === 'motion')
  const still = rows.find(row => row.kind === 'base')
  const reflections = rows.filter(row => row.reflectedFrom)
  return <ul>{gameUses.map(([use, label]) => {
    const selected = motions.find(row => !row.direction && isGameMotionName(row.name, use))
      ?? motions.find(row => isGameMotionName(row.name, use) || !!row.originalMotion && isGameMotionName(row.originalMotion, use))
    if (!selected && use === 'shoot') return null
    const primary = selected || (use === 'idle' ? still : undefined)
    const base = preview.baseDirection
    const name = selected?.originalMotion ?? primary?.label ?? '없음(기준 그림)'
    const substitutes = primary && !preview.sideView ? (preview.gameDirections ?? []).flatMap(direction => {
      if (direction === (primary.direction ?? base)) return []
      const reflected = reflections.find(row => row.direction === direction)?.reflectedFrom
      // The game's order (game-workbench `directionChoice`): its own, the side it reflects, the other of e and w, the base.
      // A 대기 looks for a motion on all of them, mirrored too, before the still pictures.
      const opposite = direction === 'e' ? 'w' : direction === 'w' ? 'e' : undefined
      const sources = [...new Set([direction, reflected, opposite])].filter(source => source !== undefined)
      for (const picture of use === 'idle' ? [false, true] : [false]) for (const source of sources) {
        const own = picture ? rows.find(row => row.kind === 'direction' && row.direction === source && !row.reflectedFrom)
          : source === base && !primary.direction ? primary : motions.find(row => row.direction === source && row.originalMotion === name)
        if (own) return [`${direction}는 ${own === primary ? base : own.label}${source === direction ? '' : ' 뒤집기'}`]
      }
      return [`${direction}는 ${primary.direction ?? base} ${['w', 'sw', 'nw'].includes(direction) ? '뒤집기' : '그림으로 대신'}`]
    }) : []
    return <li key={use}>{[label + ' · ' + name, ...substitutes].join(' · ')}</li>
  })}{preview.sideView ? <li>옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전</li> : null}</ul>
}

export function SendStep({ root, assetId, navigation, onLibrary, onSaved, onFix, onStage, stand }: {
  root: string
  assetId: string
  navigation: CharacterNavigation
  onLibrary: () => void
  onSaved: () => void
  onFix: (row: ExportPreviewRow, rows: readonly ExportPreviewRow[]) => void
  onStage: (stageId: string, direction?: Direction) => void
  stand: WorkspaceCommand
}): React.JSX.Element {
  const { gameId, gameName, picker } = useSendGame(root, assetId)
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [finish, setFinish] = useState<AssetFinishView | null>(null)
  const [reading, setReading] = useState<'foreground' | 'background' | null>('foreground')
  const [readError, setReadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<SendAttempt | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [deliveryError, setDeliveryError] = useState<string | null>(null)
  const [delivered, setDelivered] = useState(false)
  const [selected, select] = useState<string | null>(null)
  const [ask, setAsk] = useState<ExportPreview | null>(null)
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [opening, setOpening] = useState(false)
  const once = useSendOnce(setSending)
  const openOnce = useSendOnce(setOpening)
  const request = useRef(0)
  const lastPlan = useRef<ExportPreview | null>(null)
  const [queued, setQueued] = useState<{ plan: ExportPreview; approved: boolean } | null>(null)
  const compare = useTaskCompare(null)

  const reload = useCallback(async (background = false) => {
    if (!background) lastPlan.current = null
    const id = ++request.current
    // A file notification can supersede the save's read without making the old plan sendable.
    setReading(current => background && current !== 'foreground' ? 'background' : 'foreground')
    const target = { root, assetId, gameId }
    const [result, settings] = await Promise.all([
      window.aixelExport.inspectCharacterSend(target).catch(failed),
      window.aixelStages.listStages(target).catch(failed)
    ])
    if (id !== request.current) return
    const fresh = result.ok ? result.preview : null
    const previous = lastPlan.current
    if (fresh && previous && planKey(previous) !== planKey(fresh)) {
      setAttempt({ kind: 'changed', error: planChange(previous, fresh) })
    }
    lastPlan.current = fresh
    setPreview(fresh)
    setReadError(result.ok ? null : result.error)
    setFinish(settings.ok ? settings.graph.finish ?? null : null)
    setReading(null)
  }, [root, assetId, gameId])

  useEffect(() => {
    void reload()
    const stop = window.aixelStages.onCharacterTodosChanged((target) => {
      if (target.root === root && target.assetId === assetId) void reload(true)
    })
    return () => { stop(); request.current++ }
  }, [root, assetId, reload])

  const rows = preview?.rows ?? []
  const included = rows.filter(row => !row.exclusion)
  const excluded = rows.filter(row => row.exclusion && row.exclusion.kind !== 'mirrored')
  const mirrored = rows.filter(row => row.exclusion?.kind === 'mirrored')
  const omitted = (ask ?? preview)?.omittedPriorMotions ?? []
  const older = (ask?.rows ?? included).filter(row => !row.exclusion && row.olderSource)
  const labels = new Map(navigation.asset?.view.stages.map(({ def }) => [def.id, def.label]))
  for (const row of rows) if (row.kind === 'motion' && !row.id.startsWith('tag:')) labels.set(row.stageId, row.label)
  const row = included.find(row => row.id === selected) ?? included[0]
  const before = row?.comparison?.previous ?? null
  const after = row?.comparison?.current ?? null
  const diff = useTaskDiff(compare.diff ? before : null, compare.diff ? after : null)
  const recent = preview?.lastExport?.exportVersion ?? 0
  const completed = !!preview && preview.blockers.length === 1 && sentBlocker.test(preview.blockers[0])
  const stuck = preview?.blockers.find(reason => reason.startsWith(STAND_MISSING))
  const needsDirection = preview?.blockers.some(reason => reason.startsWith('방향 ') || reason.startsWith('부위 ') && reason.includes('방향 단계'))
  const loading = reading !== null && !preview
  const kind = sendActionKind(preview, attempt)
  const canSend = !!preview && !sending && !editing && reading !== 'foreground' && kind !== 'blocked'
  const pending = sending || editing || queued !== null || (reading !== null && !canSend)
  const busy = pending || reading !== null
  const changeHint = attempt?.kind === 'changed' && !attempt.error.startsWith(EXPORT_PLAN_CHANGED) ? attempt.error : null
  const error = readError ?? (attempt && (attempt.kind !== 'sent' && (attempt.kind !== 'failed' || recent <= attempt.previousExport)) ? attempt.error : null)
  const name = row ? row.label + (row.kind === 'motion' ? ' · 첫 컷' : '') : '보낼 그림'
  const previousName = `지난 ${recent}번째 묶음${row?.comparison?.previousVersion == null ? '' : ` · ${row.comparison.previousVersion}판`} · ${name}`
  const nextName = `이번 묶음${row?.version == null ? '' : ` · ${row.version}판`} · ${name}`
  const comparisonMissing = before && after ? null : row?.comparison?.reason ?? '비교할 그림 없음'

  const send = (approved = false): void => {
    if (!preview || !canSend || reading) return
    if ((older.length || omitted.length) && !approved) return setAsk(preview)
    const { baseVersion, expectedVersions } = approved && ask ? ask : preview
    if (baseVersion === null) return
    void once(async () => {
      setAsk(null)
      setDeliveryError(null)
      setDelivered(false)
      const result = await window.aixelExport.sendToGame({ root, assetId }, baseVersion, gameId, expectedVersions, approved && !!ask?.omittedPriorMotions?.length).catch(failed)
      if (result.ok) {
        rememberSentGame(root, assetId, gameId)
        setAttempt({ kind: 'sent', exportVersion: result.exportVersion })
      } else if (result.error.startsWith(EXPORT_PLAN_CHANGED)) setAttempt({ kind: 'changed', error: result.error })
      else if (result.error === EXPORT_MARKS_RECOVERY_FAILED) setAttempt({ kind: 'records-pending', error: result.error })
      else setAttempt({ kind: 'failed', previousExport: recent, error: result.error })
      await reload()
      onSaved()
    })
  }
  // A delayed file notification can arrive mid-click. Keep the button active,
  // but wait for the last overlapping read and never substitute a different plan.
  const pressKey = preview ? planKey(preview) : undefined
  useEffect(() => {
    if (queued === null || reading) return
    setQueued(null)
    if (planKey(queued.plan) === pressKey) return send(queued.approved)
    if (!preview) return
    // An approval covers only the plan it was shown with: close it, so the new one is asked about again.
    setAsk(null)
    setAttempt({ kind: 'changed', error: planChange(queued.plan, preview) })
  }, [queued, reading, pressKey, preview])
  const press = (approved: boolean): void => {
    const plan = approved && ask ? ask : preview
    if (reading === 'background' && plan) setQueued({ plan, approved })
    else send(approved)
  }
  const deliver = (): void => {
    void openOnce(async () => {
      setDelivered(false)
      const result = await window.aixelExport.openWorkbench({ root, assetId, gameId }, recent).catch(failed)
      if (result.ok) setDelivered(true)
      else setDeliveryError(result.error)
    })
  }
  const archive = async (): Promise<void> => {
    const result = await window.aixelExport.openFolder({ root, assetId, gameId }).catch(failed)
    if (!result.ok) setSettingsError(result.error)
  }
  const state = queued !== null ? '보낼 내용 확인 중' : sending ? '보내는 중' : editing ? '저장 중' : loading ? '읽는 중'
    : reading === 'foreground' ? '보낼 내용 확인 중' : readError ? '읽기 실패' : attempt?.kind === 'records-pending' ? '기록 오류'
      : completed ? `${recent}번째 묶음 보냄`
        : attempt?.kind === 'changed' ? '내용 변경' : kind === 'retry' ? '다시 시도'
          : stuck ? '막힘 · 서 있기 그림 확정 전' : kind === 'blocked' ? '보낼 수 없음'
            : ask ? '동작 확인' : `보낼 것 ${included.length} · 빠짐 ${excluded.length}`
  const next: WorkspaceCommand | null = ask || deliveryError && completed ? null
    : completed ? { id: 'open-workbench', label: 'game-workbench에서 가져오기 열기', pending: opening || busy, run: deliver }
      : stuck ? { ...stand, pending: busy }
        : {
          id: 'send', pressKey, label: kind === 'retry' ? '다시 보내기' : '보내기', pending,
          disabledWhy: canSend ? null : preview?.blockers[0] ? blockerLabel(preview.blockers[0]) : '보낼 판을 읽어 주세요.',
          run: () => press(false)
        }

  return <CharacterStageFrame root={root} navigation={navigation} onLibrary={onLibrary} legacy={null}
    state={state} next={next} note={readError ?? undefined}>
    <section className="send-step" aria-label="게임에 보내기">
      <section className="send-step-picture" aria-label="보낼 그림 비교">
        {after ? <TaskPicture compare={compare} before={before} after={after} beforeName={previousName} afterName={nextName} diff={diff} />
          : <p className="hint">{reading ? '보낼 판 확인 중' : '보낼 그림 없음'}</p>}
      </section>
      <div className="send-step-details">
        {picker(busy || opening || !!ask, () => {
          setPreview(null)
          setAttempt(null)
          setDeliveryError(null)
          setDelivered(false)
          select(null)
        })}
        {preview?.weaponless && <WeaponFilling key={preview.expectedVersions.settingsHash} motions={preview.weaponless}
          disabled={busy || !!ask} save={async changes => {
            await window.aixelExport.saveWeaponFills({ root, assetId, gameId }, preview.expectedVersions.settingsHash, changes)
            await reload()
            onSaved()
          }} />}
        {preview?.viewpointNote && <p className="hint">{preview.viewpointNote}</p>}
        {preview?.scaleNote && <p className="hint">{preview.scaleNote}</p>}
        {preview?.standNote && <p className="hint hint-warn">{preview.standNote}</p>}
        {!!preview?.blockers.length && !completed && <section aria-label="보낼 수 없는 까닭">
          <h3>보낼 수 없는 까닭</h3>
          <ul>{preview.blockers.filter(reason => !preview.paletteIssues?.length || !reason.startsWith(PALETTE_OUTSIDE)).map(reason =>
            <li key={reason}>{blockerLabel(reason)}</li>)}
          </ul>
          <SendPaletteIssues key={preview.expectedVersions.targetProfile?.gameId} root={root} assetId={assetId} preview={preview}
            onConfirmed={() => { void reload(); onSaved() }} onStage={onStage} />
          {needsDirection && <button type="button" className="ws-btn" onClick={() => navigation.map?.find(step => step.id === 'directions')?.open?.()}>방향 단계 열기</button>}
        </section>}
        {completed && <section aria-label="보낸 묶음">
          <strong>{recent}번째 묶음 · {gameName}</strong>
          <p className="hint">{blockerLabel(preview.blockers[0])}</p>
          <button type="button" className="ws-btn" onClick={() => void archive()}>보낸 묶음 폴더 보기</button>
          {deliveryError && <p role="alert">{deliveryError}</p>}
          {delivered && <p role="status">game-workbench에 가져오기 요청을 보냈습니다.</p>}
        </section>}
        {!!included.length && <section aria-label="보낼 것">
          <h3>보낼 것</h3>
          {!included.some(item => item.kind === 'motion') && <p className="hint">동작 없음 · 자세만</p>}
          <div className="send-step-rows">{included.map(item => <button key={item.id} className="ws-btn" type="button" aria-pressed={item === row}
            onClick={() => select(item.id)}>
            {item.label} · {item.version}판 · {item.frameCount}컷
            {item.source ? ` · ${sourceLabel(labels, item.source)}` : ''}
            {item.olderSource ? ' · 최신 아님' : ''}
            {item.reflectedFrom ? ` · ${item.reflectedFrom} 뒤집기` : ''}
          </button>)}</div>
        </section>}
        {preview?.trail && <TrailSend root={root} assetId={assetId} trail={preview.trail} disabled={pending || !!ask} onChanged={() => { void reload(); onSaved() }} />}
        {!!mirrored.length && <section aria-label="뒤집어 쓰는 것">
          <h3>뒤집어 쓰는 것</h3>
          <ul>{mirrored.map(item => <li key={item.id}>
            {item.originalMotion} · {item.exclusion?.reason}
            <button type="button" className="ws-btn" onClick={() => onFix(item, rows)}>동작 열기</button>
          </li>)}</ul>
        </section>}
        {!!excluded.length && <section aria-label="빠지는 것">
          <h3>빠지는 것</h3>
          <ul>{excluded.map(item => <li key={item.id}>
            {item.label} · {item.exclusion?.reason}
            <button type="button" className="ws-btn" onClick={() => onFix(item, rows)}>
              {item.exclusion?.kind === 'missing-original' ? '원동작 열기' : item.exclusion?.kind === 'missing-direction' ? '방향 열기' : '확정하러 가기'}
            </button>
          </li>)}</ul>
        </section>}
        {!!older.length && <section aria-label="옛 기준 동작">
          <h3>옛 기준 동작 {older.length}</h3>
          <ul>{older.map(item => <li key={item.id}>{item.label}
            {item.source ? ` · 쓴 기준 ${sourceLabel(labels, item.source)}` : ''}
            {item.latestSource ? ` · 최신 ${sourceLabel(labels, item.latestSource)}` : ''}
          </li>)}</ul>
          {ask && !omitted.length && <OldMotionsAsk className="send-step-ask" names={older.map(item => item.label)} sendDisabled={pending || !canSend}
            onSend={() => press(true)} onFix={() => onFix(older.find(item => !item.direction) ?? older[0], rows)} />}
        </section>}
        {!!omitted.length && <OmittedMotionsAsk names={omitted} confirming={!!ask} hasOlder={!!older.length} disabled={pending || !canSend}
          onSend={() => press(true)} onCancel={() => { setQueued(null); setAsk(null) }} />}
        {preview && <BackMotionWarning preview={preview} onStage={onStage} />}
        {rows.some(item => item.sideUnknown) && <p className="hint hint-warn">{UNKNOWN_HAND_SIDE_NOTE}</p>}
        {!readError && attempt?.kind === 'changed' && <p role="status"><span>보낼 내용이 바뀌었습니다</span>{changeHint && `. ${changeHint}`}</p>}
        {error && (readError || !changeHint) && <details open={!!readError}><summary>실패 상세</summary><p role="alert">{error}</p></details>}
        {settingsError && <p role="alert">{settingsError}</p>}
        <div className="send-step-options">
          <details><summary>받는 곳 · {gameName}</summary>
            <button type="button" className="ws-btn" disabled={busy} onClick={() => void reload(true)}>다시 읽기</button>
            {recent > 0 && !completed && <button type="button" className="ws-btn" onClick={() => void archive()}>보낸 묶음 폴더 보기</button>}
            {preview && <>
              {!preview.sideView && !included.some(item => item.kind === 'direction') && <p>기준 방향 1장</p>}
              <h3>게임 연결</h3>
              <GameConnection preview={preview} />
            </>}
          </details>
          {recent > 0 && <details onToggle={event => { if (!event.currentTarget.open) compare.setMode?.(null) }}>
            <summary>지난 묶음과 견주기 · {recent}번째 묶음</summary>
            <TaskCompareBar compare={compare} missing={comparisonMissing}
              line={comparisonMissing ?? taskCompareLine(compare.mode, previousName, nextName, null)} />
            {row && <p className="hint">{compareFacts(row).join(' · ')}</p>}
            <h3>지난 묶음</h3>
            <ul>{preview?.history.map(item => <li key={item.exportVersion}>{item.exportVersion}번째 묶음
              {item.at ? ` · ${new Date(item.at).toLocaleString('ko-KR')}` : ''}
              {item.stages.map(mark => ` · ${labels.get(mark.stageId) ?? '이름을 확인할 수 없는 항목'} ${mark.version}판`)}
            </li>)}</ul>
            <p className="hint">{preview?.historyNote}</p>
          </details>}
          <details><summary>마무리</summary>
            {finish ? <FinishSetting inline root={root} assetId={assetId} view={finish}
              disabled={sending || editing || queued !== null || reading === 'foreground' || !!ask}
              onSaving={setEditing} setMessage={setSettingsError} onSaved={async () => { await reload(); onSaved() }} />
              : <p className="hint">마무리 설정을 읽을 수 없습니다.</p>}
          </details>
        </div>
      </div>
    </section>
  </CharacterStageFrame>
}
