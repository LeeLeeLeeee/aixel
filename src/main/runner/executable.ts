// Finding `claude` and `codex`, their accounts, and the environment a run gets. An app opened from the Dock has
// a short PATH, so besides the app's PATH this asks the user's login shell once and tries the usual install
// folders. No Electron here: the CLI and the unit tests use it too.
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { CodedError } from '../../core/errorCauses'
import { RUN_TOOL_LABELS, type RunTool } from '../../shared/runs'

const MARK = '__AIXEL_PATH__'

/** Why a path cannot be run; null when it can. */
function fileProblem(path: string): 'missing' | 'folder' | 'permission' | null {
  try {
    if (!statSync(path).isFile()) return 'folder'
  } catch {
    return 'missing'
  }
  try {
    accessSync(path, constants.X_OK)
    return null
  } catch {
    return 'permission'
  }
}

function nvmBins(home: string): string[] {
  const root = join(home, '.nvm', 'versions', 'node')
  try {
    return readdirSync(root)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => join(root, v, 'bin'))
  } catch {
    return []
  }
}

function usualDirs(home: string): string[] {
  return [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...nvmBins(home),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.npm-global', 'bin')
  ]
}

let shellPath: Promise<string | null> | null = null

/** PATH as the user's login shell sets it; null when it cannot be read in 5 seconds. Asked once. */
function loginShellPath(): Promise<string | null> {
  shellPath ??= new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh'
    execFile(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], { timeout: 5000, encoding: 'utf8' }, (_error, stdout) => {
      const match = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(stdout ?? '')
      resolve(match ? match[1] : null)
    })
  })
  return shellPath
}

const unique = (dirs: string[]): string[] => [...new Set(dirs.filter(Boolean))]

function searchDirs(envPath: string | undefined, shell: string | null, home: string): string[] {
  return unique([...(envPath ?? '').split(delimiter), ...(shell ?? '').split(delimiter), ...usualDirs(home)])
}

export type Located = { path: string } | { problem: string; code: 'tool-missing' | 'tool-permission' }

/**
 * The configured path, else the first program on the search path; a Korean sentence when there is none. The app has no
 * place to set the path (only the CLI does), and the login shell's PATH is read once, so a new install needs the app reopened.
 */
export async function findTool(tool: RunTool, configured: string | null = null): Promise<Located> {
  const label = RUN_TOOL_LABELS[tool]
  const path = configured?.trim()
  if (path) {
    const problem = fileProblem(path)
    if (problem === null) return { path }
    if (problem === 'missing') return { code: 'tool-missing', problem: `설정한 ${label} 경로에 실행 파일이 없습니다: ${path}` }
    if (problem === 'folder') return { code: 'tool-permission', problem: `설정한 ${label} 경로가 파일이 아니라 폴더입니다: ${path}` }
    return { code: 'tool-permission', problem: `설정한 ${label} 파일에 실행 권한이 없습니다: ${path}` }
  }
  const home = homedir()
  const pick = (dirs: string[]): string | undefined => dirs.map((dir) => join(dir, tool)).find((p) => fileProblem(p) === null)
  const found = pick(searchDirs(process.env.PATH, null, home)) ?? pick(searchDirs(process.env.PATH, await loginShellPath(), home))
  if (found) return { path: found }
  return { code: 'tool-missing', problem: `${label}(${tool})를 찾지 못했습니다. 설치하고 로그인한 뒤 앱을 다시 열어 주세요.` }
}

/** Session variables of a Claude Code that started this app: the run is a new top-level session. */
const PARENT_SESSION = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_PID'
]

/** The environment of a run: the login shell's PATH, then the program's own folder (node next to nvm's codex). */
export async function toolEnv(executable: string, base: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const name of PARENT_SESSION) delete env[name]
  env.PATH = unique([...searchDirs(base.PATH, await loginShellPath(), homedir()), dirname(executable)]).join(delimiter)
  return env
}

// ---------- accounts ----------

/** Where each CLI keeps an account; a second account is a sibling folder (`~/.claude-b`, `~/.codex-b`). */
export const ACCOUNT_ENV: Partial<Record<RunTool, string>> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' }

export interface ToolAccount {
  /** The folder name without the dot, or the absolute path of a custom folder. */
  name: string
  home: string
  standard: boolean
}

/** The accounts found in the home folder and any custom CLI folders. */
export function listAccounts(tool: RunTool, home = homedir(), savedHome?: string | null): ToolAccount[] {
  const variable = ACCOUNT_ENV[tool]
  if (!variable) return []
  let names: string[] = []
  try {
    names = readdirSync(home)
  } catch {
    // The CLI may still use a custom configuration folder.
  }
  const accounts = names
    .filter((n) => n === `.${tool}` || new RegExp(`^\\.${tool}-[\\w-]+$`).test(n))
    .filter((n) => {
      try {
        return statSync(join(home, n)).isDirectory()
      } catch {
        return false
      }
    })
    .sort()
    .map((n) => ({ name: n.slice(1), home: join(home, n), standard: n === `.${tool}` }))
  for (const path of [process.env[variable], savedHome]) {
    if (!path || !isAbsolute(path) || accounts.some((account) => account.home === path)) continue
    try {
      if (statSync(path).isDirectory()) accounts.push({ name: path, home: path, standard: false })
    } catch {
      continue
    }
  }
  return accounts
}

/**
 * Sets the account folder for a run. `account` is an account name from `listAccounts` or an absolute folder;
 * null keeps whatever the environment already says. Throws with a plain reason for an unknown account.
 */
export function withAccount(tool: RunTool, account: string | null, env: NodeJS.ProcessEnv, home = homedir()): NodeJS.ProcessEnv {
  if (account === null) return env
  const variable = ACCOUNT_ENV[tool]
  if (!variable) throw new CodedError(`${RUN_TOOL_LABELS[tool]}는 계정을 고를 수 없습니다`, 'account-unavailable')
  const found = isAbsolute(account) ? { home: account, standard: false } : listAccounts(tool, home).find((a) => a.name === account)
  if (!found) throw new CodedError(`${RUN_TOOL_LABELS[tool]} 계정 ${account}을(를) 찾지 못했습니다`, 'account-unavailable')
  const out = { ...env }
  if (found.standard) delete out[variable]
  else out[variable] = found.home
  return out
}
