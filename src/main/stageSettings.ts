// The stage settings (Python, AI tools): read by the stages, the runner and the editors.
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { exists, readJson, writeJsonAtomic } from '../core/fsx'
import { checkPython, findPython, pythonInstallCommand } from '../core/pythonSetup'
import type { PrepareStageOptions } from '../core/stages'
import { modelProblem, RUN_TOOLS, type RunStartRequest } from '../shared/runs'
import { STAGE_SETUP_IPC, type StageSettings, type StageSettingsView } from '../shared/stageSetup'
import { handleErrorIpc } from './errorJournal'
import { listAccounts } from './runner/executable'

const settingsPath = (): string => join(app.getPath('userData'), 'stage-settings.json')
const defaultSettings: StageSettings = {
  // The stored value 'python3' has represented automatic discovery since before the rule file.
  pythonPath: 'python3', pythonAutomatic: true, agyDraw: true, defaultTool: 'codex',
  runDefaults: { claude: { account: null, model: null }, codex: { account: null, model: null }, agy: { model: null } }
}
let pythonProbe: { path: string; result: ReturnType<typeof checkPython> } | undefined
let startupPython: Promise<{ path?: string; problem?: string }> | undefined

function readRunDefaults(value: Partial<StageSettings>['runDefaults']): StageSettings['runDefaults'] {
  const read = (tool: 'claude' | 'codex') => {
    const account = value?.[tool]?.account
    const model = value?.[tool]?.model
    return {
      account: typeof account === 'string' ? account.trim() || null : null,
      model: typeof model === 'string' ? model.trim() || null : null
    }
  }
  const agyModel = value?.agy?.model
  return { claude: read('claude'), codex: read('codex'), agy: { model: typeof agyModel === 'string' ? agyModel.trim() || null : null } }
}

function settingsView(settings: StageSettings): StageSettingsView {
  return {
    ...settings,
    accounts: {
      claude: listAccounts('claude', undefined, settings.runDefaults.claude.account),
      codex: listAccounts('codex', undefined, settings.runDefaults.codex.account)
    }
  }
}

async function readSettings(): Promise<StageSettings> {
  const file = settingsPath()
  if (!(await exists(file))) return { ...defaultSettings }
  const saved = await readJson(file) as Partial<StageSettings>
  const pythonPath = typeof saved.pythonPath === 'string' ? saved.pythonPath : defaultSettings.pythonPath
  return {
    pythonPath, pythonAutomatic: pythonPath === defaultSettings.pythonPath && saved.pythonAutomatic !== false,
    // M12e: on unless turned off. The earlier `agyDesign` (01 only, off unless turned on) is not read.
    agyDraw: saved.agyDraw !== false,
    defaultTool: saved.defaultTool && RUN_TOOLS.includes(saved.defaultTool) ? saved.defaultTool : defaultSettings.defaultTool,
    runDefaults: readRunDefaults(saved.runDefaults)
  }
}

async function activePythonPath({ pythonPath: path, pythonAutomatic }: StageSettings, requireDiscovery = false): Promise<string> {
  if (!pythonAutomatic) return path
  const discovery = await discoverPython()
  if (requireDiscovery && discovery?.problem) throw new Error(discovery.problem)
  return discovery?.path ?? path
}

export async function getSettings(requireDiscovery = true): Promise<StageSettings> {
  const settings = await readSettings()
  return { ...settings, pythonPath: await activePythonPath(settings, requireDiscovery) }
}

function probePython(path: string): ReturnType<typeof checkPython> {
  pythonProbe = { path, result: checkPython(path) }
  return pythonProbe.result
}

function discoverPython(): NonNullable<typeof startupPython> {
  return startupPython ??= findPython(undefined, app.getAppPath()).then((found) => {
    pythonProbe ??= { path: found.path, result: Promise.resolve(found.status) }
    if (!found.status.ok) console.warn(found.status.error)
    return { path: found.path }
  }).catch((error: unknown) => {
    console.warn('Python 설정을 읽을 수 없습니다', error)
    return { problem: error instanceof Error ? error.message : String(error) }
  })
}

export async function getStageRunOptions(request?: RunStartRequest): Promise<PrepareStageOptions> {
  return { ...await getSettings(), resourceRoot: app.getAppPath(), inputVersion: request?.inputVersion }
}

export async function getExportOptions(): Promise<{ resourceRoot: string; pythonPath?: string }> {
  const { pythonPath, pythonAutomatic } = await readSettings()
  return { resourceRoot: app.getAppPath(), pythonPath: pythonAutomatic ? undefined : pythonPath }
}

export function registerSettingsIpc(): void {
  ipcMain.handle(STAGE_SETUP_IPC.settings, async () => settingsView(await getSettings(false)))
  handleErrorIpc(STAGE_SETUP_IPC.saveSettings, '설정 저장', 'ipc-rejected', async (_event, settings: StageSettings) => {
    const path = settings.pythonPath.trim()
    const pythonAutomatic = !path || (settings.pythonAutomatic === true && path === await activePythonPath(defaultSettings))
    const saved = {
      pythonPath: pythonAutomatic ? defaultSettings.pythonPath : path, pythonAutomatic,
      agyDraw: settings.agyDraw === true,
      defaultTool: settings.defaultTool && RUN_TOOLS.includes(settings.defaultTool) ? settings.defaultTool : defaultSettings.defaultTool,
      runDefaults: readRunDefaults(settings.runDefaults)
    }
    const why = modelProblem(saved.runDefaults.claude.model) ?? modelProblem(saved.runDefaults.codex.model) ?? modelProblem(saved.runDefaults.agy?.model ?? null)
    if (why) throw new Error(why)
    await writeJsonAtomic(settingsPath(), saved)
    const pythonPath = await activePythonPath(saved)
    if (!pythonAutomatic || !(await discoverPython()).problem) void probePython(pythonPath)
    return settingsView({ ...saved, pythonPath })
  })
  ipcMain.handle(STAGE_SETUP_IPC.python, async () => {
    const { pythonPath: configuredPath, pythonAutomatic } = await readSettings()
    const discovery = pythonAutomatic ? await discoverPython() : undefined
    if (discovery?.problem) return { ok: false as const, code: 'python-runtime' as const, error: discovery.problem }
    const pythonPath = discovery?.path ?? configuredPath
    // A failed check is tried again, so Pillow and NumPy installed into the same Python are seen without a restart.
    const cached = pythonProbe?.path === pythonPath ? await pythonProbe.result : null
    const status = cached?.ok ? cached : await probePython(pythonPath)
    if (status.ok) return { ...status, automatic: pythonAutomatic }
    return { ...status, ...(status.missing && { installCommand: pythonInstallCommand(pythonPath, status.missing) }) }
  })
  void readSettings().then(async ({ pythonPath, pythonAutomatic }) => {
    if (pythonAutomatic) {
      await discoverPython()
      return
    }
    const status = await probePython(pythonPath)
    if (!status.ok) console.warn(status.error)
  }).catch((error: unknown) => {
    console.warn('Python 설정을 읽을 수 없습니다', error)
  })
}
