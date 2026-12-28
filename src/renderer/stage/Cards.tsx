import { useEffect, useId, useState } from 'react'
import { RegionReferenceToggle } from '../common/RegionReferenceToggle'
import { RUN_TOOL_LABELS, type CleanCellSpan, type CleanupOption, type CleanupOverrides, type CleanupReview, type OverlapCell, type RunLog, type RunResult, type RunView, type RunWorker } from '../../shared/runs'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { checkStateWord, type CheckReport, type StageBody, type StageCheck, type StageView, type UpstreamChange } from '../../shared/stages'
import { limbWords } from '../../shared/bodyWords'
import { BROKEN_PARTS_CHECK, PART_REACH_CHECK } from '../../shared/rig'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { Crop } from './Picture'
import { StateChip } from './StateChip'
import { CLEANUP_RULE_LABELS, isDepthRun, type CleanRule, type CleanupFocus, type cleanupGroups } from './stageModel'
import { cellKey, CHIP_WORDS, designCountText, elapsedText, frameTimeChange, generationMessage, josa, marksPoints, pickedDots, poseCuts, queueWaitText, ro, runFailureDetail, takesCuts, upstreamCellCount, type RedoForm, type RedoKind } from './words'
import { groupCuts, type CutRow } from './cutChecks'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

// ── 검사 ───────────────────────────────────────────────────

export interface NumberedCheck {
  n: number
  check: StageCheck
}

/** Failing blocking checks first, then notices; each gets a number used on the picture too. */
export function numberChecks(report: CheckReport | null): { failing: NumberedCheck[]; passing: StageCheck[]; notices: NumberedCheck[] } {
  const checks = report?.checks ?? []
  const failing = checks.filter((c) => c.level === 'block' && !c.ok)
  const passing = checks.filter((c) => c.level === 'block' && c.ok)
  const notices = checks.filter((c) => c.level === 'notice')
  return {
    failing: failing.map((check, i) => ({ n: i + 1, check })),
    passing,
    notices: notices.map((check, i) => ({ n: failing.length + i + 1, check }))
  }
}

function passingText(passing: StageCheck[]): string {
  const rows = groupCuts(passing.map((check, i) => ({ n: i, check })))
  return rows.map((row) => row.kind === 'one' ? `${row.item.check.label} ${row.item.check.amount}` : `${row.label} ${row.amount}`).join(' · ')
}

function subjectText(stage: StageView): string {
  const subject = stage.checks?.subject
  if (!subject) return ''
  if (subject.kind === 'ai-draft') return 'AI 작업본'
  if (subject.kind === 'version') return `${subject.version}판`
  const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId)
  return picked ? `시안 ${picked.number}` : '작업본'
}

/** 다시 검사 on an editable stage: why the button is off (or null), and how the last check run went. */
export interface Recheck {
  why: string | null
  note: string | null
  onRun: () => void
}

export const checkKey = (check: StageCheck): string => `${check.id}:${check.frameId ?? ''}`

export function ChecksCard({ stage, selected, onSelect, recheck, folded = false, inTodo = true, onSettings, title = '검사' }: {
  stage: StageView
  /** W74 wfix 12: 「픽셀 검사」 where a task holds several stages. */
  title?: string
  selected: string | null
  onSelect: (id: string) => void
  recheck: Recheck | null
  /** U2 (3, 12): a character's checks start as one or two lines; their findings are grouped in 「할 일」 above. */
  folded?: boolean
  /** M20 4: 「할 일」 holds this stage's findings; after confirming it holds none, and the folded line says how many. */
  inTodo?: boolean
  onSettings?: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const { failing, passing, notices } = numberChecks(stage.checks)
  const model = stage.def.id === MANNEQUIN_STAGE
  const row = ({ n, check }: NumberedCheck): React.JSX.Element => {
    const modelNotice = model && check.level === 'notice'
    return (
      <li key={checkKey(check)} className="check-item">
        <button type="button" className={modelNotice ? 'check-row check-row-detail' : 'check-row'} aria-pressed={selected === checkKey(check)} onClick={() => onSelect(checkKey(check))}>
          <span className={check.level === 'block' ? 'num num-block' : 'num'}>{n}</span>
          <span className="check-label">{check.level === 'block' ? `${check.label} · 확정 전 수정` : check.label}{modelNotice ? <span className="check-detail"><strong>{checkStateWord(check)}</strong> · {check.text}</span> : null}</span>
          {modelNotice ? null : <span className="check-amount">{check.amount}</span>}
        </button>
      </li>
    )
  }
  // A cut group picks its first cut.
  const groupRow = (row: Extract<CutRow, { kind: 'all' }>): React.JSX.Element => {
    const [{ n, check }] = row.items
    return (
      <li key={`all-${check.id}`} className="check-item">
        <button type="button" className="check-row" aria-pressed={row.items.some(({ check: c }) => selected === checkKey(c))} onClick={() => onSelect(checkKey(check))}>
          <span className="num">{n}</span>
          <span className="check-label">{row.label}</span>
          <span className="check-amount">{row.amount}</span>
        </button>
      </li>
    )
  }
  // Summarize notices that found nothing. Model notices and findings passed by a person keep their selectable details.
  const isSummaryNotice = ({ check }: NumberedCheck): boolean => !model && check.ok && !check.id.startsWith('passed-look-')
  const passedNotices = notices.filter(isSummaryNotice).map(({ check }) => check)
  const noticeRows = groupCuts(notices.filter((notice) => !isSummaryNotice(notice))).map((r) => r.kind === 'one' ? row(r.item) : groupRow(r))
  const off = stage.checksOff ?? []
  const offLine = onSettings ? (
    <div className="checks-off-line">
      <span className="hint" role="status">{off.length ? `꺼 둔 검사 ${off.length}개 · ${off.map(({ label }) => label).join(', ')}` : ''}</span>
      <button type="button" className="btn btn-sm" onClick={onSettings}>검사 설정</button>
    </div>
  ) : null
  const total = failing.length + passing.length
  const noticeFindings = notices.filter(({ check }) => !check.ok).length
  const findings = failing.length + noticeFindings
  // W65: the folded line says whether 확정 is blocked, not one count that mixes blocks and notices.
  const foldedFindings = failing.length > 0 ? `확정 막는 검사 ${failing.length}개 · 알림 ${noticeFindings}개` : `확정 가능 · 알림 ${noticeFindings}개`
  const recheckRow = recheck ? (
    <div className="act-row">
      <button type="button" className="btn btn-sm" disabled={recheck.why !== null} onClick={recheck.onRun}>
        다시 검사
      </button>
      <span className={recheck.note ? 'hint hint-warn' : 'hint'}>{recheck.note ?? recheck.why ?? '작업본 검사'}</span>
    </div>
  ) : null
  if (folded && !open && stage.checks) {
    const unfold = <button type="button" className="btn btn-sm" aria-expanded={false} onClick={() => setOpen(true)}>펼치기</button>
    return (
      <section className="card checks-folded">
        {findings === 0 ? (
          <>
            <div className="checks-fold-line">
              <h3>{title}</h3>
              <span>{total > 0 ? `필수 검사 ${total}개 통과` : `필수 검사 없음`}</span>
              {total > 0 || notices.length > 0 ? unfold : null}
            </div>
            {notices.length > 0 ? <p className="hint">알림 0개</p> : null}
          </>
        ) : (
          <div className="checks-fold-line">
            <h3>{title}</h3>
            <span>{inTodo ? `검사 ${total + notices.length}개 · 할 일에 지적 표시` : foldedFindings}</span>
            {unfold}
          </div>
        )}
        {offLine}
        {recheckRow}
      </section>
    )
  }
  return (
    <section className="card">
      <h3 className={folded ? 'checks-fold-line' : undefined}>
        {title} <span className="hint">{subjectText(stage)}</span>
        {folded ? <button type="button" className="btn btn-sm" aria-expanded onClick={() => setOpen(false)}>접기</button> : null}
      </h3>
      {!stage.checks ? <p className="hint">검사 결과 없음</p> : null}
      {stage.checks && failing.length > 0 ? <ul className="check-list">{failing.map(row)}</ul> : null}
      {stage.checks && failing.length === 0 ? (
        <>
          <p className="strong">{total > 0 ? `필수 검사 ${total}개 통과` : `필수 검사 없음`}</p>
          {passing.length > 0 ? <p className="hint">{passingText(passing)}</p> : null}
        </>
      ) : null}
      {stage.checks && failing.length > 0 && passing.length > 0 ? <p className="hint">나머지 막는 검사 {passing.length}개 통과 · {groupCuts(passing.map((check, i) => ({ n: i, check }))).map((r) => r.kind === 'one' ? r.item.check.label : r.label).join(' · ')}</p> : null}
      {notices.length > 0 ? <p className="hint">알림 {noticeFindings}개</p> : null}
      {noticeRows.length > 0 ? <ul className="check-list">{noticeRows}</ul> : null}
      {passedNotices.length > 0 ? <p className="hint">알림 통과 · {passingText(passedNotices)}</p> : null}
      {offLine}
      {recheckRow}
    </section>
  )
}

export function CleanRulesCard({ rules, selected, onSelect, waiting, firstRun, skippable, candidateReview = false, onSettings }: {
  rules: CleanRule[]
  selected: CleanRule | null
  onSelect: (key: string | null) => void
  waiting: boolean
  firstRun: boolean
  skippable: boolean
  candidateReview?: boolean
  onSettings?: () => void
}): React.JSX.Element {
  const recalculate = firstRun ? '실행' : '정리 다시 계산 · 바로 실행'
  const preserve = skippable ? ' · 정리 없이 넘기면 픽셀 판 사용' : ''
  const advice = candidateReview ? null : selected?.setting
    ? `${selected.setting} 끄기 → ${waiting ? '버리기 → ' : ''}${recalculate}${preserve}`
    : selected ? `드문 색 복원${preserve}` : null
  return (
    <section className={rules.length ? 'card clean-rules' : 'card clean-rules is-placeholder'} aria-label="정리가 고친 칸">
      <h3>정리가 고친 칸</h3>
      <div className="clean-rule-buttons">
        {rules.map(({ key, label, count }) => (
          <button key={key} type="button" className="btn btn-sm" aria-pressed={selected?.key === key}
            onClick={() => onSelect(selected?.key === key ? null : key)}>{label} {count.toLocaleString()}칸</button>
        ))}
      </div>
      <p className="hint clean-rule-selection" role="status">
        {selected ? `${selected.cells.length ? '그림에 표시 중' : '고른 규칙'} · ${selected.label} ${selected.count.toLocaleString()}칸` : '고른 규칙 없음'}
      </p>
      {selected && !selected.cells.length ? <p className="hint">픽셀 위치 기록 없음</p> : null}
      {advice ? (
        <div className="act-row">
          <span className="hint clean-rule-hint">{advice}</span>
          {selected?.setting && onSettings ? <button type="button" className="btn btn-sm" onClick={onSettings}>검사 설정</button> : null}
        </div>
      ) : null}
    </section>
  )
}

function cleanupChoiceText(option: CleanupOption): string {
  return `${CLEANUP_RULE_LABELS[option.rule]} · ${option.color ? `${option.color} 색으로 바꿈` : '지움'}`
}

export function CleanupReviewCard({ review, groups, gaps, focus, onFocus, busy, error, onPreview, onOpenRedo, task }: {
  review: CleanupReview
  groups: ReturnType<typeof cleanupGroups>
  gaps: CleanCellSpan[][]
  focus: CleanupFocus | null
  onFocus: (focus: CleanupFocus) => void
  busy: boolean
  error: string | null
  onPreview: (overrides: CleanupOverrides) => void
  onOpenRedo?: () => void
  task?: {
    clearFocus: () => void
    describeOption: (option: CleanupOption) => React.ReactNode
  }
}): React.JSX.Element {
  const { plan, ai, selection, overrides } = review
  const { outline } = plan
  const outlineLockId = useId()
  const primaryDescriptionId = useId()
  const [group, setGroup] = useState<CleanupOption['rule'] | null>(null)
  const shown = groups.find(({ rule }) => rule === group) ?? (task ? undefined : groups[0])
  const picked = shown?.entries.find(({ candidate }) => focus?.kind === 'candidate' && candidate.id === focus.id)
  const candidate = picked?.candidate
  const recommendation = candidate ? ai.recommendations[candidate.id] : null
  const current = candidate?.options.find(({ id }) => id === selection.options[candidate.id])
  const recommended = candidate?.options.find(({ id }) => id === recommendation?.optionId)
  const [primary, ...alternatives] = candidate?.options ?? []
  const outlineLocked = !selection.outline && candidate?.options.some(({ requiresOutline }) => requiresOutline)
  const controlSize = task ? { minHeight: 36 } : undefined
  const choose = (option: string | null | undefined): void => {
    if (!candidate) return
    const options = { ...overrides.options }
    if (option === undefined) delete options[candidate.id]
    else options[candidate.id] = option
    onPreview({ ...overrides, options })
  }
  return (
    <section className="card cleanup-review" aria-label="정리 후보">
      <h3>정리 후보 {plan.candidates.length.toLocaleString()}개</h3>
      {outline ? (
        <div className="cleanup-outline">
          <div className="run-actions">
            {([['외곽선 후보 색', outline.color], ['가장 어두운 색', outline.darkest]] as const).map(([label, color]) => (
              <button key={label} type="button" className="btn btn-sm cleanup-swatch" style={controlSize}
                aria-pressed={focus?.kind === 'color' && focus.color === color} onClick={() => onFocus({ kind: 'color', color })}>
                <span style={{ backgroundColor: color }} aria-hidden="true" />{label} {color}
              </button>
            ))}
          </div>
          <label className="cleanup-toggle">
            <input type="checkbox" checked={selection.outline} disabled={busy} onChange={(e) => {
              const checked = e.currentTarget.checked
              if (checked && focus?.kind !== 'candidate') onFocus({ kind: 'color', color: outline.color })
              onPreview({ ...overrides, outline: checked })
            }} />
            이 색 쓰기
          </label>
          {ai.outline ? <p className="hint">AI 추천 · {ai.outline.use ? '이 색 쓰기' : '이 색 보류'} · {ai.outline.reason}</p> : null}
          {!selection.outline ? <p className="hint">이 색이 필요한 고침은 잠겨 있습니다.</p> : null}
        </div>
      ) : null}
      {groups.length ? (
        <>
          <div className="run-actions" role="group" aria-label="후보 규칙">
            {groups.map(({ rule, label, entries }) => (
              <button key={rule} type="button" className="btn btn-sm" style={controlSize} aria-pressed={shown?.rule === rule}
                aria-expanded={task ? shown?.rule === rule : undefined}
                onClick={() => {
                  if (task && shown?.rule === rule) {
                    setGroup(null)
                    task.clearFocus()
                    return
                  }
                  setGroup(rule)
                  onFocus({ kind: 'rule', rule })
                }}>
                {label} {entries.length.toLocaleString()}개{task && shown?.rule === rule ? ' · 펼침' : ''}
              </button>
            ))}
          </div>
          {Object.keys(selection.options).length === 0 ? (
            <p className="hint">적용한 후보 없음</p>
          ) : null}
          {onOpenRedo ? (
            <div className="run-actions">
              <button type="button" className="btn btn-sm" onClick={onOpenRedo}>AI 판단 설정</button>
            </div>
          ) : null}
        </>
      ) : null}
      {shown ? (
        <>
          <div className="cleanup-candidate-list" role="group" aria-label={`${shown.label} 후보`}>
            {shown.entries.map(({ candidate, number }) => (
              <button key={candidate.id} type="button" className="btn btn-sm" style={controlSize} aria-pressed={candidate.id === picked?.candidate.id}
                onClick={() => onFocus({ kind: 'candidate', id: candidate.id })}>
                후보 {number}
              </button>
            ))}
          </div>
          {picked && candidate && primary ? (
            <div className="cleanup-candidate">
              <h4>{shown.label} 후보 {picked.number}</h4>
              <div className="run-actions" role="group" aria-label={`후보 ${picked.number} 선택`}>
                <button type="button" className="btn btn-sm" style={controlSize} aria-pressed={current?.id === primary.id} aria-describedby={outlineLocked && primary.requiresOutline ? `${primaryDescriptionId} ${outlineLockId}` : primaryDescriptionId}
                  disabled={busy || primary.requiresOutline && !selection.outline} onClick={() => choose(primary.id)}>고침</button>
                <button type="button" className="btn btn-sm" style={controlSize} aria-pressed={!current}
                  disabled={busy} onClick={() => choose(null)}>그대로 둠</button>
                <span id={primaryDescriptionId} className="hint cleanup-swatch">
                  {primary.color ? <span style={{ backgroundColor: primary.color }} aria-hidden="true" /> : null}
                  {cleanupChoiceText(primary)}
                </span>
              </div>
              {task ? task.describeOption(current ?? primary) : null}
              {alternatives.length || (!task && recommendation) ? <div className="run-actions">
                {alternatives.length ? (
                  <label className="run-pick">
                    <span className="hint">다르게 고침</span>
                    <select className="input input-sm" style={controlSize} value={alternatives.some(({ id }) => current?.id === id) ? current?.id : ''}
                      aria-describedby={outlineLocked && alternatives.some(({ requiresOutline }) => requiresOutline) ? outlineLockId : undefined}
                      disabled={busy || alternatives.every(({ requiresOutline }) => requiresOutline && !selection.outline)}
                      onChange={(e) => choose(e.target.value)}>
                      <option value="" disabled>수정안 고르기</option>
                      {alternatives.map((option) => <option key={option.id} value={option.id} disabled={option.requiresOutline && !selection.outline}>{cleanupChoiceText(option)}</option>)}
                    </select>
                  </label>
                ) : null}
                {!task && recommendation ? (
                  <button type="button" className="btn btn-sm" disabled={busy || !Object.hasOwn(overrides.options, candidate.id)}
                    onClick={() => choose(undefined)}>AI 추천으로 되돌리기</button>
                ) : null}
              </div> : null}
              {outlineLocked ? <p className="hint" id={outlineLockId}>이 후보의 잠긴 고침은 외곽선 색을 기준으로 합니다. 「이 색 쓰기」를 켜면 고칠 수 있습니다.</p> : null}
              <p className="hint">AI 추천 · {recommendation ? recommended ? cleanupChoiceText(recommended) : '그대로 둠' : '없음'}</p>
              {recommendation ? <p className="hint">{recommendation.reason}</p> : null}
              <p className="hint">지금 선택 · {current ? cleanupChoiceText(current) : '그대로 둠'}</p>
            </div>
          ) : null}
        </>
      ) : null}
      {error ? <p className="hint hint-warn" role="alert">미리보기를 바꾸지 못했습니다. {error}</p> : null}
      {gaps.length ? (
        <div className="cleanup-gaps">
          <h4>손질에서 확인</h4>
          <p className="hint">{task ? '빈 칸은 직접 칠할 수 있습니다.' : '빈 칸은 손질 단계에서 직접 칠할 수 있습니다.'}</p>
          <ul className="cleanup-candidate-list">
            {gaps.map((spans, index) => (
              <li key={index}>
                <button type="button" className="btn btn-sm" style={controlSize} aria-pressed={focus?.kind === 'gap' && focus.index === index}
                  onClick={() => onFocus({ kind: 'gap', index })}>
                  빈 틈 {index + 1} · {spans.reduce((total, { width }) => total + width, 0).toLocaleString()}칸
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

/** 고른 곳 확대: always takes its place, so picking a row does not move the cards below. */
export function ZoomCard({ src, title, text, cell, placeholder = false, emptyWithoutCell = false }: { src: string | null; title: string | null; text: string; cell: { x: number; y: number } | null; placeholder?: boolean
  /** W74 task screens: a pick with no cell clears the box and says why, instead of showing the whole picture. */
  emptyWithoutCell?: boolean }): React.JSX.Element {
  const clear = placeholder || (emptyWithoutCell && !cell)
  return (
    <section className={placeholder ? 'card zoom-card is-placeholder' : 'card zoom-card'}>
      <Crop src={clear ? null : src} cell={cell} cells={12} px={60} whole={!emptyWithoutCell && !!title && !cell} />
      <div>
        <p className="strong">{title ? `고른 곳 확대 · ${title}` : '고른 곳 확대'}</p>
        <p className="zoom-text">{text}</p>
      </div>
    </section>
  )
}

// ── 실행 ───────────────────────────────────────────────────

export function RunCard({ run, scope, reason, log, now, onCancel }: {
  run: RunView
  scope: string
  reason: string | null
  log: RunLog | null
  now: number
  onCancel: () => void
}): React.JSX.Element {
  const lines = (log?.lines ?? []).slice(-4)
  const queued = run.state === 'queued'
  return (
    <section className="card">
      <div className="card-head">
        <h3>
          실행 {run.number} <StateChip chip={{ text: CHIP_WORDS[queued ? 'wait' : 'work'], tone: queued ? 'wait' : 'work' }} />
        </h3>
        <span className="hint mono">{queued ? '' : elapsedText(run.startedAt, now)}</span>
      </div>
      <p className="strong">범위: {scope}</p>
      {reason ? <p className="quote">「{reason}」</p> : null}
      <ol className="run-log">
        {queued ? <li className="run-log-now">{queueWaitText(run.ahead)}</li> : null}
        {!queued && lines.length === 0 ? <li className="run-log-now">{run.progress.lastLine || '시작'}</li> : null}
        {lines.map((line, i) => (
          <li key={`${line.at}-${i}`} className={i === lines.length - 1 ? 'run-log-now' : ''}>
            <span className="run-log-when">{i === lines.length - 1 ? '지금' : '끝남'}</span>
            {line.text}
          </li>
        ))}
      </ol>
      {run.progress.total ? <p className="hint">{run.progress.done ?? 0} / {run.progress.total}</p> : null}
      <div className="act-row">
        <button type="button" className="btn" disabled={run.stopping} onClick={onCancel}>
          실행 취소
        </button>
        <span className="hint">{run.stopping ? '멈추는 중 · 기록만 남김' : '취소하면 기록만 남김'}</span>
      </div>
    </section>
  )
}

function Swatch({ color }: { color: string | null }): React.JSX.Element {
  return <span className="swatch" style={{ background: color ?? 'transparent' }} />
}

export function ResultCard({ run, scope, result, error, onReload, keep, onKeep, onKeepAll, picksMissing, busy, onAccept, onUnderlay, onDiscard, painted, directionCount = null, model = false, buttonsAbove = false }: {
  run: RunView
  scope: string
  result: RunResult | null
  /** Why the result could not be read; discarding still works without it. */
  error: string | null
  onReload: () => void
  keep: Map<string, 'mine' | 'ai'>
  onKeep: (cell: OverlapCell, choice: 'mine' | 'ai') => void
  onKeepAll: (choice: 'mine' | 'ai') => void
  picksMissing: number
  busy: boolean
  /** `cellsOnly`: the person changed the rig or the finishing values meanwhile, so only the AI's cells go in. */
  onAccept: (cellsOnly: boolean) => void
  onUnderlay: () => void
  onDiscard: () => void
  painted: boolean
  /** 07 방향: the directions the result has besides the base; cells say nothing there (each direction is a new cut). */
  directionCount?: number | null
  /** 모형: the run changes model values, not cells; the slider shows the guide before and after. */
  model?: boolean
  /** U2: 「할 일」 holds 버리기 and 받기, so the card keeps only what it alone has. */
  buttonsAbove?: boolean
}): React.JSX.Element {
  const script = run.worker.type === 'app'
  const changed = result ? result.aiCells.length + result.overlaps.length : 0
  const rigBlocked = result?.rig?.blocked ?? null
  const finishBlocked = result?.finish && !result.finish.takeable ? result.finish.why : null
  const blocked = rigBlocked ?? finishBlocked
  const acceptWhy = error ? '결과 읽기 실패'
    : !result ? '결과 읽는 중'
    : blocked && changed === 0 ? '받을 픽셀 없음 · 버리기 → 다시 실행'
    : picksMissing > 0 ? `겹친 픽셀 ${picksMissing}개 선택 필요`
    : busy ? '처리 중' : null
  const acceptText = blocked && changed === 0 ? null
    : rigBlocked ? '픽셀만 받기 · AI 관절·부위와 팔레트 밖 색 제외'
    : finishBlocked ? '픽셀만 받기 · AI 마무리 값 제외'
    : model ? '모형 값 받기 · 편집기에서 한 번에 되돌리기 가능' : null
  return (
    <section className="card">
      <div className="card-head">
        <h3>
          실행 {run.number} {script ? '스크립트 결과' : '결과'} <StateChip chip={{ text: CHIP_WORDS.mine, tone: 'mine' }} />
        </h3>
        {!script && result && directionCount !== null ? <span className="hint">방향 그림 {directionCount}장</span> : null}
        {!script && result && directionCount === null && !model && !isDepthRun(run.task) ? (
          <span className="hint">
            바뀐 픽셀 {changed}개{painted ? ` · 고른 곳 밖 ${result.outsidePainted.length}개` : ''}
          </span>
        ) : null}
      </div>
      <p className="strong">범위: {scope}</p>
      {error ? (
        <div className="act-row">
          <span className="hint hint-warn">결과 읽기 실패 · {error}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onReload}>
            다시 읽기
          </button>
        </div>
      ) : null}
      {result && result.edits.length > 0 ? (
        <ul className="edit-list">
          {result.edits.map((edit, i) => (
            <li key={edit.id}>
              <span className="num">{LETTERS[i] ?? '·'}</span>
              <span className="edit-reason">{edit.reason}</span>
              {model ? null : <span className="check-amount">{edit.cells}픽셀</span>}
            </li>
          ))}
        </ul>
      ) : null}
      {result && result.overlaps.length > 0 ? (
        <>
          <p className="strong">
            겹친 픽셀 {result.overlaps.length}개 · {picksMissing > 0 ? `${picksMissing}개 선택 필요` : '선택 완료'}
          </p>
          <div className="act-row">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onKeepAll('mine')}>모두 내 것</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onKeepAll('ai')}>모두 AI 것</button>
          </div>
          <ul className="overlap-list">
            {result.overlaps.map((cell) => {
              const choice = keep.get(cellKey(cell)) ?? null
              return (
                <li key={cellKey(cell)} className="overlap-row">
                  <span className="mono">
                    ({cell.x}, {cell.y})
                  </span>
                  <span className="hint overlap-state">{choice === 'mine' ? '내 것 남김' : choice === 'ai' ? 'AI 것 남김' : '고르기 전'}</span>
                  <span className="seg">
                    <button type="button" aria-pressed={choice === 'mine'} disabled={busy} onClick={() => onKeep(cell, 'mine')}>
                      내 것 <Swatch color={cell.mine} /> <span className="mono">{cell.mine ?? '투명'}</span>
                    </button>
                    <button type="button" aria-pressed={choice === 'ai'} disabled={busy} onClick={() => onKeep(cell, 'ai')}>
                      AI 것 <Swatch color={cell.ai} /> <span className="mono">{cell.ai ?? '투명'}</span>
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
      {result?.rig ? <p className={rigBlocked ? 'hint hint-warn' : 'hint'}>{model ? '바뀐 값' : '관절과 부위'} · {result.rig.summary}{rigBlocked ? ` · ${rigBlocked.split('.')[0]}` : ''}</p> : null}
      {result?.finish ? <p className={finishBlocked ? 'hint hint-warn' : 'hint'}>마무리 값 · {result.finish.text}{finishBlocked ? ` · ${finishBlocked.split('.')[0]}` : ''}</p> : null}
      {!script && result && result.overlaps.length === 0 && directionCount === null && !model && !isDepthRun(run.task) ? (
        <p className="hint">겹친 픽셀 없음{result.mineCount > 0 ? ` · 내가 고친 픽셀 ${result.mineCount}개 유지` : ''}</p>
      ) : null}
      {buttonsAbove ? null : (
        <div className="two-btn">
          <button type="button" className="btn" disabled={busy} onClick={onDiscard}>
            버리기
          </button>
          <button type="button" className="btn-primary" disabled={acceptWhy !== null} onClick={() => onAccept(blocked !== null)}>
            {blocked ? '픽셀만 받기' : '받기'}
          </button>
        </div>
      )}
      {result?.canTakeUnderlay && !buttonsAbove ? (
        <button type="button" className="btn" disabled={busy || !!error} onClick={onUnderlay}>밑바탕으로 받기</button>
      ) : null}
      {acceptWhy && !error && picksMissing === 0 ? <p className="hint">{acceptWhy}</p> : null}
      {acceptText ? <p className="hint">{acceptText}</p> : null}
    </section>
  )
}

// ── 앞이 바뀜 ──────────────────────────────────────────────

export function UpstreamCard({ stage, change, inputLabel, busy, onChoose, modelBehind = false, restartWords }: {
  stage: StageView
  change: UpstreamChange
  modelBehind?: boolean
  /** W95: what 다시 시작 does with the hand edits, where it is not the usual 밑그림 (a box wall's 손질). */
  restartWords?: string
  inputLabel: string
  busy: boolean
  onChoose: (choice: 'keep' | 'restart') => void
}): React.JSX.Element {
  const latest = stage.versions.at(-1)
  const mine = latest ? `${stage.def.label} ${latest.version}판` : `${stage.def.label} 작업본`
  const times = frameTimeChange(change, true)
  // M10c: a new 모형 version changes values (body, pose, view), not cells; 다시 시작 fills the joints from it again.
  const model = change.stageId === MANNEQUIN_STAGE
  const skipped = model ? '새 체형·자세·방향 제외'
    : change.resized ? '새 그림 제외' : `바뀐 픽셀 ${upstreamCellCount(change)}개 제외`
  return (
    <section className="card">
      <h3>앞 판 바뀜</h3>
      {modelBehind ? <p className="hint">모형부터 맞추기 → 「뒤 단계 이어서 만들기」 · 여기서는 관절만 다시 시작</p> : null}
      <button type="button" className="choice" disabled={busy || !!stage.heldWhy} onClick={() => onChoose('keep')}>
        <span className="strong">{mine} 그대로 쓰기</span>
        <span className="hint">
          {inputLabel} {change.used.version}판 유지 · {skipped}{times ? ` · ${times} 제외` : ''}
        </span>
      </button>
      <button type="button" className="choice" disabled={busy || !!stage.heldWhy} onClick={() => onChoose('restart')}>
        <span className="strong">
          {inputLabel} {change.latest.version}판에서 다시 시작
        </span>
        <span className="hint">
          {restartWords ?? (stage.def.id === MANNEQUIN_STAGE
            ? '모형에서 맞춘 값 유지 · 그림의 크기나 자리가 바뀌면 「손질 그림에 맞추기」'
            : model ? '관절 다시 채움 · 손으로 옮긴 관절은 이전 작업본에 보관'
            : '새 작업본 · 지금 작업본을 밑그림으로 사용')} · 기존 판과 작업본 보관
        </span>
      </button>
      {stage.heldWhy ? <p className="hint">{stage.heldWhy}</p> : null}
    </section>
  )
}

/**
 * M10c: 05 filled from the 모형 shows how the model lies on 04 before 06 cuts by it; 06 shows what is left after the
 * blocking checks (빈 부위, 관절 연결, 부스러기, 작은 조각) with the bend sheet, in one place. Both lead back to 모형.
 */
export function qualityRows(stage: StageView | undefined): StageCheck[] {
  if (!stage) return []
  const joints = stage.def.id === '05-joints'
  const ids = joints ? ['modelOverlap', 'modelJoints'] : [BROKEN_PARTS_CHECK, PART_REACH_CHECK, 'emptyParts', 'joints', 'crumbs', 'tinyParts', 'flex']
  return ids.flatMap((id) => stage.checks?.checks.filter((check) => check.id === id) ?? [])
}

export function QualityFinding({ check, onReason }: { check: StageCheck; onReason?: () => void }): React.JSX.Element {
  return <>
    <span className="strong">{check.label}</span> <span className="state-word">{checkStateWord(check)}</span>
    <br />
    <span className="hint">{check.pictureUrl ? check.text.replace(/\s*—\s*\S+\.png를 봅니다$/, '') : check.text}</span>
    {/* The reason is typed once, in the 확정 card; this only takes the person there. */}
    {!check.ok && (check.id === BROKEN_PARTS_CHECK || check.id === PART_REACH_CHECK) && onReason ? (
      <>
        <br />
        <button type="button" className="btn btn-sm" onClick={onReason}>확정 까닭 적기</button>
      </>
    ) : null}
  </>
}

export function RigQualityCard({ stage, model, onModel }: { stage: StageView; model: boolean; onModel: () => void }): React.JSX.Element | null {
  const joints = stage.def.id === '05-joints'
  // W65: 빈 몸통과 팔다리 blocks 확정, so the card lists it too and does not say 「빈 부위 없음」 over a block.
  const rows = qualityRows(stage)
  if (rows.length === 0) return null
  const flex = rows.find(({ id }) => id === 'flex')
  return (
    <section className="card rig-quality">
      <h3>{joints ? '모형과 손질 그림' : '부위 품질'}</h3>
      <ul>
        {rows.map((check) => (
          <li key={checkKey(check)}>
            <QualityFinding check={check} onReason={stage.confirmReason && !stage.confirmWhy ? toConfirmReason : undefined} />
          </li>
        ))}
      </ul>
      {flex?.pictureUrl ? <img className="rig-quality-picture" src={flex.pictureUrl} alt={limbWords('팔다리를 크게 꺾어 본 전신', stage.body)} /> : null}
      {flex?.pictureUrl ? <p className="hint">{flexSheetHint(stage.body)}</p> : null}
      {model ? (
        <>
          <button type="button" className="btn btn-sm" onClick={onModel}>모형 단계에서 다시 맞추기</button>
          <p className="hint">{joints ? '모형을 고쳐 확정하면 관절 단계의 「앞이 바뀜」에서 모형으로 다시 채웁니다.' : '부스러기를 지운 뒤에도 남는 문제가 모형과 그림이 어긋나서라면, 모형을 다시 맞추고 관절과 부위를 다시 채웁니다.'}</p>
        </>
      ) : null}
    </section>
  )
}

/**
 * Under the 굽힘 sheet (flex_review.flex): a row per moving limb, the setup pose, 60° forward, 45° back, the middle joint
 * bent 60° when the limb has two bones, raised straight up. Every 사람형 and 네발 limb has two bones (five poses); a fin,
 * wheel or door of a body made of parts may have one (four poses), so that hint says which rows have the bend.
 */
export function flexSheetHint(body: StageBody | null | undefined): string {
  if (!body || body.limbs) return '한 줄이 팔다리 하나입니다. 왼쪽부터 원래 자세, 앞으로 60°, 뒤로 45°, 가운데 관절 60° 굽힘, 위로 들기입니다.'
  return '한 줄이 움직이는 부위 하나입니다. 왼쪽부터 원래 자세, 앞으로 60°, 뒤로 45°, 위로 들기입니다. 마디가 둘 이상 이어진 부위는 위로 들기 앞에 가운데 관절 60° 굽힘이 하나 더 있습니다.'
}

/** Takes the person to the 확정 card's reason box, the one place a reason is typed. */
function toConfirmReason(): void {
  const box = document.getElementById('confirm-reason')
  box?.scrollIntoView({ block: 'center' })
  box?.focus()
}

// ── 시작과 다시 요청 ───────────────────────────────────────

export interface InputChoice {
  label: string
  versions: number[]
  draftVersion?: number
  /** M10c: 05 from the model, the confirmed 모형 version fitted to the 04 version the run starts from. */
  model?: number
}

const REDO_TABS: { kind: RedoKind; label: string }[] = [
  { kind: 'reason', label: '이유만 적고 다시' },
  { kind: 'painted', label: '칠한 곳만 다시' },
  { kind: 'cuts', label: '정한 컷만 다시' },
  { kind: 'restart', label: '처음부터 다시' }
]

function tabText(stage: StageView, form: RedoForm, input: InputChoice | null, both: boolean): string {
  if (stage.def.candidates) {
    return form.kind === 'restart'
      ? `요청 글로 새 시안 ${designCountText(form.count, both)} · 기존 시안 보관`
      : designReasonText(stage, form.count, both)
  }
  if (form.kind === 'painted') return '칠한 곳만 다시 그리기'
  if (form.kind === 'cuts') {
    if (stage.kindPanel?.panel === 'states') return '고른 상태 한 장만 그리기 · 다른 상태 유지'
    return stage.kindPanel?.panel === 'poses'
      ? '고른 자세만 다시 그리기 · 해당 잡는 점과 끝점 비움 · 다른 자세와 편집 유지'
      : `타임라인에서 고른 컷${form.cuts.length ? ` ${form.cuts.length}장` : ''}만 다시 그리기 · 첫 컷 유지`
  }
  if (form.kind === 'restart' && fromModel(stage)) return `${input?.label ?? '손질'} 확정 판과 그 판에 맞춘 모형${input?.model ? `(${input.model}판)` : ''}으로 관절을 새로 채웁니다. 지금 작업본은 기록에 남습니다.`
  if (form.kind === 'restart' && input?.draftVersion !== undefined) return `현재 기준 ${input.label} ${input.draftVersion}판 · 고른 판으로 다시 시작`
  if (form.kind === 'restart') return `${input?.label ?? '앞 단계'} 확정 판에서 시작 · 지금 작업본은 기록에 보관`
  if (stage.def.runner === 'script') return '정해진 변환이라 이유만으로는 그림이 바뀌지 않을 수 있습니다.'
  if (marksPoints(stage, form)) return '네 자세의 빈 잡는 점과 끝점 채우기 · 그림 유지'
  if (stage.kindPanel?.panel === 'poses' && stage.kindPanel.finish?.kind === 'poses') return '네 자세의 잡는 점과 끝점 다시 찍기 · 그림 유지'
  return '결과를 받으면 작업본 변경 · 이전 시도 보관'
}

/** W66 T2-d: 「이유만 적고 다시」 on the design stage starts from the picked 시안 (`words.ts` designRedo); it says which. */
export function designReasonText(stage: StageView, count: number, both = false): string {
  const amount = designCountText(count, both)
  const picked = stage.design?.candidates.find(({ id }) => id === stage.design?.pickedId)
  if (picked?.pixel === 'drawn') return `고른 시안 ${picked.number}의 도트 그림을 이유대로 고쳐 한 장 더 받습니다. 지금 그림은 남습니다.`
  if (!picked) return `고른 시안이 없어 요청 글에 이유만 붙여 시안 ${amount}을 받습니다. 받은 시안은 이 줄 끝에 붙고, 지금 시안은 남습니다.`
  return `고른 시안 ${picked.number}${josa(picked.number, '을', '를')} 바탕으로 이유대로 고친 시안 ${amount}을 더 받습니다. 받은 시안은 이 줄 끝에 붙고, 지금 시안은 남습니다.`
}

/** M10c: 05 of a character with the 모형 stage fills its joints from the model. */
function fromModel(stage: StageView): boolean {
  return stage.def.id === '05-joints' && stage.def.inputs.includes(MANNEQUIN_STAGE)
}

function InputPick({ input, value, onChange }: { input: InputChoice; value: number | null; onChange: (v: number | null) => void }): React.JSX.Element {
  const newest = input.versions.at(-1)
  return (
    <label className="run-pick">
      <span className="hint">쓸 {input.label} 판</span>
      <select className="input input-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">{input.draftVersion !== undefined ? `작업본의 판 (${input.draftVersion}판)` : `최신 판${newest ? ` (${newest}판)` : ''}`}</option>
        {[...input.versions].reverse().map((v) => (
          <option key={v} value={v}>
            {v}판
          </option>
        ))}
      </select>
    </label>
  )
}

function CountPick({ value, both, onChange }: { value: number; both: boolean; onChange: (n: number) => void }): React.JSX.Element {
  return (
    <label className="run-pick">
      <span className="hint">시안 수</span>
      <select className="input input-sm" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {[1, 2, 3, 4, 5, 6].map((n) => (
          <option key={n} value={n}>
            {designCountText(n, both)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function StartCard({ stage, form, setForm, input, pickInput, scope, pick, why, onSend, before = null, sendAbove = false, withAgy = false }: {
  withAgy?: boolean
  stage: StageView
  form: RedoForm
  setForm: (f: RedoForm) => void
  input: InputChoice | null
  /** The run starts fresh from an input version the person may pick (02, 03); otherwise it works on the draft. */
  pickInput: boolean
  scope: string
  pick: React.ReactNode
  /** A choice of its own row above the AI picker (07: the directions to draw). */
  before?: React.ReactNode
  why: string | null
  onSend: () => void
  /** U2: 「할 일」 holds the run button and the AI line; the card keeps the choices only it has. */
  sendAbove?: boolean
}): React.JSX.Element {
  return (
    <section className="card">
      <h3>{stage.def.candidates ? '시안 받기' : `${stage.def.label} 실행`}</h3>
      {!stage.def.candidates && pickInput && fromModel(stage) ? (
        <p className="hint">{input?.label ?? '손질'} 확정 판과 맞는 모형{input?.model ? ` ${input.model}판` : ''}으로 관절 채우기</p>
      ) : null}
      {pickInput && !stage.def.candidates && !fromModel(stage) && input?.draftVersion !== undefined ? (
        <p className="hint">현재 기준 {input.label} {input.draftVersion}판 · 고른 판으로 다시 시작</p>
      ) : null}
      {stage.def.candidates ? <CountPick both={withAgy} value={form.count} onChange={(count) => setForm({ ...form, count })} /> : null}
      {pickInput && input && input.versions.length > 0 && !stage.def.candidates ? <InputPick input={input} value={form.inputVersion} onChange={(inputVersion) => setForm({ ...form, inputVersion })} /> : null}
      <p className="strong scope-line">범위: {scope}</p>
      {before}
      {sendAbove ? null : (
        <>
          {pick}
          <div className="run-actions">
            <button type="button" className="btn" disabled={why !== null} onClick={onSend}>
              {stage.def.candidates ? '시안 요청' : '실행'}
            </button>
          </div>
          <p className="hint hint-warn why-slot">{why ?? ''}</p>
        </>
      )}
    </section>
  )
}

/**
 * W65: the 다시 요청 button names who does the work: the app's script, or the AI picked below. W66 U12: the app's
 * script works the stage out again by its rules (「관절 다시 계산」); 「앱에서 다시 만들기」 read as something else.
 */
export function redoButtonText(worker: RunWorker, withAgy = false, stageLabel = ''): string {
  if (worker.type === 'app') return stageLabel === '정리' ? '정리 다시 계산 · 바로 실행' : stageLabel ? `${stageLabel} 다시 계산` : '다시 계산'
  const tool = RUN_TOOL_LABELS[worker.choice.tool]
  return withAgy && worker.choice.tool !== 'agy' ? `${tool}와 agy에 다시 요청` : `${tool}에 다시 요청`
}

export function RedoCard({ stage, form, setForm, input, scope, pick, why, onSend, before = null, worker, withAgy = false, cleanup, cardRef, folded = false }: {
  stage: StageView
  worker: RunWorker
  /** 시안 asked of Codex and agy together (둘 다). */
  withAgy?: boolean
  /** Nothing asks for a redo (the stage is confirmed): only its heading shows until it is opened. */
  folded?: boolean
  form: RedoForm
  setForm: (f: RedoForm) => void
  input: InputChoice | null
  scope: string
  pick: React.ReactNode
  /** A choice of its own row above the AI picker (07: the directions to draw). */
  before?: React.ReactNode
  why: string | null
  onSend: () => void
  cardRef?: React.Ref<HTMLElement>
  cleanup?: {
    status: string | null
    aiStatus: string | null
    waiting: boolean
    off: string[]
    ai: boolean
    model: string
    setAi: (ai: boolean) => void
    setModel: (model: string) => void
  }
}): React.JSX.Element {
  // Stages with several cuts (06 자세, 04 프레임) pick cuts instead of painting one picture. W66 U12: a stage only the
  // app's script redoes takes no reason, so 「이유만 적고 다시」 is not offered there and 「처음부터 다시」 is the tab.
  // 리뷰 8: a stage whose 이유 and 칠한 곳 redo go to an AI (`redoRunner`, 타일·재질 마무리) keeps the tab.
  const scriptOnly = stage.def.runner === 'script' && stage.def.redoRunner !== 'ai'
  // W160: 06 상태 draws one state at a time, and needs no reason.
  const states = stage.kindPanel?.panel === 'states'
  const tabs = REDO_TABS.filter((t) => (t.kind !== 'painted' || !(stage.def.candidates || takesCuts(stage))) && (t.kind !== 'cuts' || takesCuts(stage))
    && (t.kind !== 'reason' || !scriptOnly) && (!states || t.kind === 'cuts'))
  const offTab = !tabs.some((t) => t.kind === form.kind)
  useEffect(() => {
    if (offTab) setForm({ ...form, kind: 'restart' })
  }, [offTab, form, setForm])
  const poses = poseCuts(stage)
  return (
    <section className={cleanup ? 'card cleanup-redo' : 'card'} ref={cardRef} tabIndex={cardRef ? -1 : undefined}>
      <details className="redo-fold" open={!folded || form.kind === 'painted'}>
      <summary><h3>다시 요청</h3></summary>
      {cleanup ? (
        <div className="cleanup-run-status" role="status">
          {cleanup.status ? <strong>{cleanup.status}</strong> : null}
          {cleanup.aiStatus ? <span className="hint">{cleanup.aiStatus}</span> : null}
        </div>
      ) : null}
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.kind} type="button" role="tab" aria-selected={form.kind === t.kind} onClick={() => setForm({ ...form, kind: t.kind })}>
            {states ? 'AI로 그리기' : t.kind === 'restart' && poses.length > 0 ? '네 자세 다시' : t.kind === 'restart' && fromModel(stage) ? '모형으로 다시 채우기'
              : t.kind === 'restart' && input?.draftVersion !== undefined ? '앞 판 골라 다시' : t.label}
          </button>
        ))}
      </div>
      <p className="hint tab-text">{cleanup
        ? form.kind === 'painted' ? '작업본의 칠한 곳만 확인'
          : '고른 픽셀 판에서 정리 후보 찾기'
        : tabText(stage, form, input, withAgy)}</p>
      <textarea
        className="input textarea textarea-sm"
        aria-label={cleanup ? '다시 계산할 이유' : undefined}
        placeholder={form.kind === 'restart' && stage.designRequest === '' && stage.hasDesignReferences === false ? '요청 글' : form.kind === 'restart' || states || marksPoints(stage, form) ? '이유 (적지 않아도 됩니다)' : '무엇이 아쉬운지 적어 주세요'}
        value={form.reason}
        onChange={(e) => setForm({ ...form, reason: e.target.value })}
      />
      {/* Keeps the version row's height on every tab, so switching tabs moves nothing below it. */}
      <div className={stage.def.candidates || (input && input.versions.length > 0) || poses.length > 0 ? 'pick-row pick-row-kept' : 'pick-row'}>
        {stage.def.candidates && !(form.kind === 'reason' && pickedDots(stage)) ? <CountPick both={withAgy} value={form.count} onChange={(count) => setForm({ ...form, count })} /> : null}
        {form.kind === 'cuts' && poses.length > 0 ? (
          <span className="seg" role="group" aria-label={states ? '그릴 상태' : '다시 그릴 자세'}>
            {poses.map(({ frameId, label }) => {
              const on = form.cuts.includes(frameId)
              return (
                <button key={frameId} type="button" aria-pressed={on}
                  onClick={() => setForm({ ...form, cuts: states ? [frameId] : on ? form.cuts.filter((id) => id !== frameId) : [...form.cuts, frameId] })}>
                  {label}
                </button>
              )
            })}
          </span>
        ) : null}
        {form.kind === 'restart' && input && input.versions.length > 0 && !stage.def.candidates ? (
          <InputPick input={input} value={form.inputVersion} onChange={(inputVersion) => setForm({ ...form, inputVersion })} />
        ) : null}
      </div>
      <p className="strong scope-line">범위: {scope}</p>
      {before}
      {pick}
      {form.kind === 'painted' && worker.type === 'cli' && worker.choice.tool !== 'agy' && stage.draft?.regionReference
        ? <RegionReferenceToggle kind={stage.draft.regionReference} omitted={form.omitReference ?? false} setOmitted={(omitReference) => setForm({ ...form, omitReference })} />
        : null}
      {cleanup ? (
        <div className="cleanup-ai-fields">
          <label className="cleanup-toggle">
            <input type="checkbox" checked={cleanup.ai} onChange={(e) => cleanup.setAi(e.target.checked)} /> AI 판단 받기
          </label>
          <label className="run-pick">
            <span className="hint">모델</span>
            <input className="input input-sm" value={cleanup.model} disabled={!cleanup.ai} placeholder="CLI 기본 모델"
              onChange={(e) => cleanup.setModel(e.target.value)} />
          </label>
        </div>
      ) : null}
      <div className="run-actions">
        <button type="button" className="btn" disabled={why !== null} onClick={onSend}>
          {cleanup ? '정리 다시 계산' : redoButtonText(worker, withAgy, stage.def.label)}
        </button>
      </div>
      {cleanup ? (
        <>
          <p className="hint cleanup-redo-note">{cleanup.waiting ? '다시 계산하면 대기 중인 결과와 선택을 버립니다.' : '결과를 받으면 작업본 변경'}</p>
          {cleanup.off.length ? <p className="hint">꺼진 규칙 · {cleanup.off.join(', ')} · 검사 설정에서 바꿀 수 있습니다.</p> : null}
        </>
      ) : worker.type === 'app' ? <p className="hint">같은 규칙으로 다시 계산 · 결과를 받으면 작업본 변경</p> : null}
      <p className="hint hint-warn why-slot">{why ?? ''}</p>
      </details>
    </section>
  )
}

/** A failed run: why it stopped. A canceled run is told in the message line above the picture only. */
function failureLine(run: RunView): string {
  const reason = generationMessage(run) ?? run.failure?.reason ?? '까닭을 남기지 않았습니다.'
  const detail = runFailureDetail(run)
  return detail ? `${reason} (${detail})` : reason
}

/** M12e: one 시안 받기 asked Codex and agy. Each AI's run in words; a failure says why, beside the other's 시안. */
export function DesignBatchCard({ runs }: { runs: RunView[] }): React.JSX.Element {
  const state = (run: RunView): string => {
    if (run.state === 'queued') return '기다리는 중'
    if (run.state === 'running') return `그리는 중 · ${run.progress.lastLine}`
    if (run.state === 'done') return `끝남 · 시안 ${run.progress.done ?? 0}장 받음`
    return run.state === 'failed' ? '실패' : '취소함'
  }
  return (
    <section className="card" aria-label="시안 요청">
      <h3>시안 요청 · {runs.map((run) => run.worker.type === 'cli' ? RUN_TOOL_LABELS[run.worker.choice.tool] : run.worker.name).join('와 ')}</h3>
      <ul className="design-batch">
        {runs.map((run) => (
          <li key={run.runId}>
            <p className="design-batch-line" role="status">
              <strong>{run.worker.type === 'cli' ? RUN_TOOL_LABELS[run.worker.choice.tool] : run.worker.name}</strong> · 실행 {run.number} · {state(run)}
            </p>
            {run.progress.designNotice && <p className="hint hint-warn" tabIndex={0}>{run.progress.designNotice}</p>}
            {run.state === 'failed' ? (
              <>
                <p className="hint" tabIndex={0}>이유: {failureLine(run)}</p>
                <RunLoginHelp key={run.runId} run={run} />
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** 리뷰 7: the card under a failed run that sends the request again, and its button, as the screen names them. */
export type RetryPlace = { card: string; button: string }

/**
 * W74 wfix 26: what to press to send a failed AI request again. 리뷰 7: only the card the screen really shows
 * (`place`); null without one, and for the app's scripts.
 */
export function stoppedRetryLine(run: RunView, place: RetryPlace | null): string | null {
  if (run.worker.type !== 'cli' || !place) return null
  return `다시 실행 · 「${place.card}」 → 「${place.button}」`
}

export function StoppedCard({ run, scope, retry = null }: { run: RunView; scope: string; retry?: RetryPlace | null }): React.JSX.Element {
  const retryLine = stoppedRetryLine(run, retry)
  return (
    <section className="card">
      <div className="card-head">
        <h3>
          실행 {run.number} <span className="state-word">실패</span>
        </h3>
        <span className="hint">
          {elapsedText(run.startedAt ?? run.queuedAt, 0, run.endedAt)} 뒤 멈춤
        </span>
      </div>
      <p className="strong">범위: {scope}</p>
      <p className="hint stage-review-status" tabIndex={0}>
        이유: {failureLine(run)}
      </p>
      <RunLoginHelp key={run.runId} run={run} />
      <p className="hint">내 작업본 유지 · 실패 기록만 보관</p>
      {retryLine ? <p className="hint">{retryLine}</p> : null}
    </section>
  )
}

// ── 확정 ───────────────────────────────────────────────────

export function ConfirmCard({ text, label, why, busy, onConfirm, onEdit, editLabel, editWhy = null, error = null, primary = true, after = null, extra = null }: {
  /** M47: a button on the same row after the press (게임에 보낸 뒤 「폴더 열기」 beside 「보냄」). */
  extra?: React.ReactNode
  /** 사용성 16: what follows a press that is done (게임에 보내기: the next step in game-workbench). */
  after?: React.ReactNode
  /** U2: plain when 「할 일」 holds the screen's orange button (the next action). */
  primary?: boolean
  text: string
  label: string
  why: string | null
  busy: boolean
  onConfirm: () => void
  onEdit: (() => void) | null
  editLabel: string
  /** Why 직접 고치기 is off (the stage has no draft of its own yet). */
  editWhy?: string | null
  /** 흠 14: why the last press was refused (보내기 거절), said as an error under the buttons. */
  error?: string | null
}): React.JSX.Element {
  return (
    <section className="card confirm-card">
      <p className="confirm-text">{why ?? text}</p>
      <div className={`${onEdit ? 'two-btn' : 'one-btn'}${extra ? ' with-extra' : ''}`}>
        {onEdit ? (
          <button type="button" className="btn" disabled={editWhy !== null} aria-describedby="confirm-edit-why" onClick={onEdit}>
            {editLabel}
          </button>
        ) : null}
        <button type="button" className={primary ? 'btn-primary' : 'btn'} disabled={why !== null || busy} onClick={onConfirm}>
          {label}
        </button>
        {extra}
      </div>
      {onEdit ? <p id="confirm-edit-why" className="hint why-slot">{editWhy ?? ''}</p> : null}
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
      {after}
    </section>
  )
}

export function confirmLabel(stage: StageView, next: number): string {
  const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId)
  if (stage.def.candidates && picked) return `시안 ${picked.number}${ro(picked.number)} 확정`
  return `${next}판으로 확정`
}
