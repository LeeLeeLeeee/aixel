import { useEffect, useState } from 'react'
import { modelProblem, RUN_TOOLS, RUN_TOOL_LABELS, type RunChoice, type RunTool } from '../../shared/runs'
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

/**
 * `from`: the choice of the run this one follows (다시 요청 keeps the account, model and effort picked first). It is taken when
 * it changes; picking by hand afterwards wins until the next run.
 */
export function useRunChoice(agy: AgyOffer = 'none', from: RunChoice | null = null) {
  const { settings, error } = useStageSettings()
  const [toolPick, setTool] = useState<RunTool | null>(() => {
    if (from) return from.tool
    const last = localStorage.getItem(KEY)
    return RUN_TOOLS.find((t) => t === last) ?? null
  })
  const [bothPicked, setBoth] = useState(() => localStorage.getItem(BOTH_KEY) !== '0')
  const [overrides, setOverrides] = useState<ChoiceOverrides>(() => fromChoice(from))
  const fromKey = from ? `${from.tool}/${from.account ?? ''}/${from.model ?? ''}/${from.effort ?? ''}` : ''
  useEffect(() => {
    if (!from) return
    setTool(from.tool)
    setOverrides(fromChoice(from))
  }, [fromKey])
  const agyOn = agy !== 'none' && settings?.agyDraw === true
  const tools: RunTool[] = agyOn ? ['codex', 'agy', 'claude'] : ['claude', 'codex']
  const both = agyOn && agy === 'pair' && bothPicked
  const tool = toolPick ?? settings?.defaultTool ?? 'codex'
  const shownTool = both ? 'codex' : tools.includes(tool) ? tool : 'codex'
  const defaults = shownTool === 'agy' ? null : settings?.runDefaults[shownTool]
  const accounts = shownTool === 'agy' ? [] : settings?.accounts[shownTool] ?? []
  const account = overrides[shownTool]?.account ?? defaults?.account ?? ''
  const model = overrides[shownTool]?.model ?? defaults?.model ?? ''
  const choice: RunChoice = { tool: shownTool, account: account || null, model: model.trim() || null, effort: overrides[shownTool]?.effort ?? null }
  const why = !settings ? error ?? '실행 설정 읽는 중'
    : account && !accounts.some((item) => item.name === account) ? '계정 폴더 없음'
      : modelProblem(choice.model)
  const change = (values: { account?: string; model?: string }): void =>
    setOverrides((current) => ({ ...current, [shownTool]: { ...current[shownTool], ...values } }))
  const pickTool = (value: RunTool | 'both'): void => {
    setBoth(value === 'both')
    if (value !== 'both') setTool(value)
  }
  return { choice, tools, accounts, model, why, ready: settings !== null, setTool: pickTool, change, both, offerBoth: agyOn && agy === 'pair' }
}

export function AccountSelect({ value, accounts, onChange, disabled }: {
  value: string
  accounts: { name: string; home: string }[]
  onChange: (value: string) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <select className="input input-sm" value={value} title={accounts.find((account) => account.name === value)?.home} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">기본 계정</option>
      {accounts.map(({ name, home }) => <option key={name} value={name} title={home}>{name}</option>)}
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
        <input className="input input-sm" placeholder="기본 모델" value={pick.model} onChange={(e) => pick.change({ model: e.target.value })} disabled={!pick.ready || disabled} />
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
