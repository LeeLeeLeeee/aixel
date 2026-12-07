import { RUN_TOOLS, type RunChoice, type RunTool } from '../../shared/runs'

const KEY = 'aixel.runTool'

/** The AI the person picked last (실행할 AI); Codex until one is picked. Account and model stay the CLI's own. */
export function savedChoice(): RunChoice {
  const saved = localStorage.getItem(KEY)
  const tool = RUN_TOOLS.find((t) => t === saved) ?? 'codex'
  return { tool, account: null, model: null, effort: null }
}

export function saveChoice(tool: RunTool): RunChoice {
  localStorage.setItem(KEY, tool)
  return { tool, account: null, model: null, effort: null }
}
