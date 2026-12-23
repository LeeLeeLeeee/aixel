import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import { modelProblem, RUN_TOOLS, RUN_TOOL_LABELS, type RunChoice, type RunTool } from '../../shared/runs'
import { waitWords } from '../workspace/runWaitWords'
import './runButton.css'
import { useStageSettings } from './StageSettings'

const KEY = 'aixel.runTool'
/** M12e: 01 「Codex와 agy 둘 다」 is remembered apart from the tool ('0' after picking one AI; unset = 둘 다). */
const BOTH_KEY = 'aixel.runBoth'

/** Remembers the picked AI for the next request; `both` only where 둘 다 can be picked (01 시안). */
export function saveTool(tool: RunTool, both?: boolean): void {
  localStorage.setItem(KEY, tool)
  if (both !== undefined) localStorage.setItem(BOTH_KEY, both ? '1' : '0')
}

/**
 * Where agy can be picked (M12e). agy only draws new pictures (out of its own image-generator): `pick` offers it
 * beside Claude and Codex, `pair` also offers 「Codex와 agy 둘 다」 (01 시안, the default), `none` hides it (runs that
 * change cells with the app's tools, reviews). The setting 「그림 요청에 agy 쓰기」 off hides it everywhere.
 */
export type AgyOffer = 'none' | 'pick' | 'pair'

type ChoiceOverrides = Partial<Record<RunTool, Partial<Omit<RunChoice, 'tool'>>>>

function fromChoice(from: RunChoice | null): ChoiceOverrides {
  // An empty account or model is the CLI default the run used, not a gap to fill from the settings.
  return from ? { [from.tool]: { account: from.account ?? '', model: from.model ?? '', effort: from.effort } } : {}
}

const preferenceEvent = 'aixel-run-choice'
function subscribeChoice(notify: () => void): () => void {
  window.addEventListener(preferenceEvent, notify)
  return () => window.removeEventListener(preferenceEvent, notify)
}

type CharacterChoice = { root: string; assetId: string; exclude?: RunTool | null }

/**
 * `from`: the choice of the run this one follows (다시 요청 keeps the account, model and effort picked first). It is taken when
 * it changes; picking by hand afterwards wins until the next run.
 */
export function useRunChoice(agy: AgyOffer = 'none', from: RunChoice | null = null, scope?: CharacterChoice) {
  const key = scope ? `${KEY}:${scope.root}|${scope.assetId}` : null
  const saved = useSyncExternalStore(subscribeChoice, () => key && localStorage.getItem(key), () => null)
  const preference: { tool: RunTool; overrides: ChoiceOverrides } | null = saved ? JSON.parse(saved) : null
  const { settings, error } = useStageSettings()
  const [toolPick, setTool] = useState<RunTool | null>(() => {
    if (from) return from.tool
    if (scope) return null
    const last = localStorage.getItem(KEY)
    return RUN_TOOLS.find((t) => t === last) ?? null
  })
  const [bothPicked, setBoth] = useState(() => localStorage.getItem(BOTH_KEY) !== '0')
  const [local, setOverrides] = useState<ChoiceOverrides>(() => fromChoice(from))
  const fromKey = from ? `${from.tool}/${from.account ?? ''}/${from.model ?? ''}/${from.effort ?? ''}` : ''
  useEffect(() => {
    if (!from) return
    setTool(from.tool)
    setOverrides(fromChoice(from))
  }, [fromKey])
  const agyOn = agy !== 'none' && settings?.agyDraw === true
  const offered: RunTool[] = agyOn ? ['codex', 'agy', 'claude'] : ['claude', 'codex']
  const tools = offered.filter((t) => t !== scope?.exclude)
  const overrides = from || !preference ? local : preference.overrides
  const both = agyOn && agy === 'pair' && bothPicked
  const tool = (from ? toolPick : preference?.tool ?? toolPick) ?? settings?.defaultTool ?? 'codex'
  // agy is the 기본 AI, or was picked before, where it cannot be used.
  const fromAgy = !both && tool === 'agy' && !tools.includes('agy')
  const shownTool = both || (fromAgy && tools.includes('codex')) ? 'codex' : tools.includes(tool) ? tool : tools[0]
  const defaults = shownTool === 'agy' ? null : settings?.runDefaults[shownTool]
  const accounts = shownTool === 'agy' ? [] : settings?.accounts[shownTool] ?? []
  const account = overrides[shownTool]?.account ?? defaults?.account ?? ''
  const model = overrides[shownTool]?.model ?? defaults?.model ?? ''
  const choice: RunChoice = { tool: shownTool, account: account || null, model: model.trim() || null, effort: overrides[shownTool]?.effort ?? null }
  const why = !settings ? error ?? '실행 설정 읽는 중'
    : account && !accounts.some((item) => item.name === account) ? '계정 폴더 없음'
      : modelProblem(choice.model)
  const remember = (tool: RunTool, overrides: ChoiceOverrides): void => {
    if (!key) return
    localStorage.setItem(key, JSON.stringify({ tool, overrides }))
    window.dispatchEvent(new Event(preferenceEvent))
  }
  const change = (values: { account?: string; model?: string }): void => {
    const updated = { ...overrides, [shownTool]: { ...overrides[shownTool], ...values } }
    setOverrides(updated)
    remember(shownTool, updated)
  }
  const pickTool = (value: RunTool | 'both'): void => {
    setBoth(value === 'both')
    if (value === 'both') return
    setTool(value)
    remember(value, overrides)
  }
  return { choice, tools, accounts, model, why, ready: settings !== null, setTool: pickTool, change, both, offerBoth: agyOn && agy === 'pair', fromAgy }
}

export function AccountSelect({ value, accounts, onChange, disabled }: {
  value: string
  accounts: { name: string }[]
  onChange: (value: string) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">기본 계정</option>
      {accounts.map(({ name }) => <option key={name} value={name}>{name}</option>)}
      {value && !accounts.some((item) => item.name === value) ? <option value={value} disabled>{value} (폴더 없음)</option> : null}
    </select>
  )
}

/** The AI select alone. W66 (U6b): the new-asset screen puts it beside the game and palette, and the rest under 「더 정하기」. */
export function RunToolField({ pick, toolLabel = '실행할 AI', toolId, disabled }: {
  pick: ReturnType<typeof useRunChoice>
  toolLabel?: string
  toolId?: string
  disabled?: boolean
}): React.JSX.Element {
  return (
    <label className="run-pick">
      <span className="hint">{toolLabel}</span>
      <select id={toolId} className="input input-sm" value={pick.both ? 'both' : pick.choice.tool} onChange={(e) => pick.setTool(e.target.value as RunTool | 'both')} disabled={!pick.ready || disabled}>
        {pick.offerBoth ? <option value="both">Codex + agy</option> : null}
        {pick.tools.map((tool) => <option key={tool} value={tool}>{pick.offerBoth && tool !== 'claude' ? `${RUN_TOOL_LABELS[tool]}만` : RUN_TOOL_LABELS[tool]}</option>)}
      </select>
    </label>
  )
}

/** The account and model of the picked AI (none for agy, which has neither). */
export function RunAccountFields({ pick, disabled }: { pick: ReturnType<typeof useRunChoice>; disabled?: boolean }): React.JSX.Element | null {
  if (pick.choice.tool === 'agy') return null
  return (
    <>
      <label className="run-pick">
        <span className="hint">계정</span>
        <AccountSelect value={pick.choice.account ?? ''} accounts={pick.accounts} onChange={(account) => pick.change({ account })} disabled={!pick.ready || disabled} />
      </label>
      <label className="run-pick">
        <span className="hint">모델</span>
        <input className="input input-sm" placeholder="CLI 기본 모델" value={pick.model} onChange={(e) => pick.change({ model: e.target.value })} disabled={!pick.ready || disabled} />
      </label>
    </>
  )
}

export function RunChoiceFields({ pick, toolLabel = '실행할 AI', toolId }: {
  pick: ReturnType<typeof useRunChoice>
  toolLabel?: string
  toolId?: string
}): React.JSX.Element {
  return (
    <div className="run-choice">
      <RunToolField pick={pick} toolLabel={toolLabel} toolId={toolId} />
      <RunAccountFields pick={pick} />
    </div>
  )
}

export function RunButton({ pick, label, className = 'btn btn-sm', disabled, onClick, usual, generations, expanded, blocked, title, note }: {
  pick: ReturnType<typeof useRunChoice>
  label: string
  className?: string
  disabled?: boolean
  onClick: () => void
  usual?: string | null
  generations?: number
  title?: string
  /** What the picked AI is used for, when it is not all the work. */
  note?: string
  blocked?: boolean
  expanded?: boolean
}): React.JSX.Element {
  const cost = [usual, generations === undefined ? null : waitWords.generations(generations)].filter(Boolean).join(' · ')
  return <span className="run-split">
    <button type="button" className={className} disabled={disabled} title={title} aria-expanded={expanded} onClick={onClick}>{blocked ? label : waitWords.button(label)}</button>
    <RunPopover label={waitWords.choose} className={className} arrow>
      <RunChoiceFields pick={pick} />
      {note && <p className="hint">{note}</p>}
      {pick.fromAgy && <p className="hint">agy는 여기서 쓸 수 없어 {RUN_TOOL_LABELS[pick.choice.tool]}로 바꿨습니다.</p>}
      <p className="hint">{waitWords.remembered}</p>
      {cost && <p>{cost}</p>}
      {pick.why && <p className="hint hint-warn">{pick.why}</p>}
    </RunPopover>
  </span>
}

export function RunPopover({ label, className, arrow, children, popoverId }: {
  label: string; className: string; arrow?: boolean; children: ReactNode; popoverId?: string
}): React.JSX.Element {
  const generatedId = useId()
  const id = popoverId ?? generatedId
  return <>
    <button type="button" className={arrow ? className.replace('ws-next', 'run-primary') + ' run-arrow' : className} popoverTarget={id} aria-label={label}>{arrow ? '▾' : label}</button>
    <div id={id} popover="auto" className="run-options" aria-label={label}>{children}</div>
  </>
}
