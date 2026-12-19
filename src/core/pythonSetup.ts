import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { readRuleFile } from './ruleFile'
import { PYTHON_TOOLS_NEEDED, PYTHON_TOOLS_NEXT, pythonModuleProblems, type StagePythonModule, type StagePythonImportFailure } from '../shared/stageSetup'

const runProcess = promisify(execFile)
const PYTHON_MODULES: readonly StagePythonModule[] = ['Pillow', 'NumPy']
const PYTHON_PROBE = `
import importlib, importlib.util, sys

ok = True
for module, label in [('PIL', 'Pillow'), ('numpy', 'NumPy')]:
    try:
        if importlib.util.find_spec(module) is None:
            print(label)
            ok = False
            continue
        importlib.import_module(module)
    except Exception as error:
        lines = [line.strip() for line in str(error).splitlines() if line.strip()]
        reason = f'{type(error).__name__}: {lines[-1]}' if lines else type(error).__name__
        print(label, reason, sep='\t')
        ok = False
if not ok:
    sys.exit(1)
assert sys.version_info >= (3, 10)
print(sys.version.split()[0])
`

export async function checkPython(pythonPath: string, timeout = 6000): Promise<
  { ok: true; version: string } | { ok: false; error: string; code: 'python-runtime' | 'python-modules'; missing?: StagePythonModule[]; failedImports?: StagePythonImportFailure[] }
> {
  try {
    const { stdout } = await runProcess(pythonPath, ['-B', '-c', PYTHON_PROBE], { timeout, killSignal: 'SIGKILL' })
    return { ok: true, version: stdout.trim() }
  } catch (error) {
    const noPython = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    const lines = error instanceof Error && 'stdout' in error ? String(error.stdout).split(/\r?\n/) : []
    const missing = PYTHON_MODULES.filter((module) => lines.includes(module))
    const failedImports = PYTHON_MODULES.flatMap((module) => {
      const prefix = `${module}\t`
      const reason = lines.find((line) => line.startsWith(prefix))?.slice(prefix.length)
      return reason ? [{ module, reason }] : []
    })
    const modules = missing.length > 0 || failedImports.length > 0 || (error instanceof Error && /(?:ModuleNotFoundError|ImportError):/.test(error.message))
    const detail = failedImports.length ? pythonModuleProblems(missing, failedImports).join(' · ') : PYTHON_TOOLS_NEXT
    return { ok: false, code: modules ? 'python-modules' : 'python-runtime',
      error: `${noPython ? `Python을 찾지 못했습니다(${pythonPath}). ` : ''}${PYTHON_TOOLS_NEEDED}. ${detail}`,
      ...(missing.length && { missing }), ...(failedImports.length && { failedImports }) }
  }
}

// Imports take about 0.15 s locally. Bound both individual checks and the total time settings may wait.
const PROBE_TIMEOUT_MS = 2000
const DIRECTORY_TIMEOUT_MS = 500
const DISCOVERY_TIMEOUT_MS = 8000
const BATCH_SIZE = 3
const pathPart = z.string().trim().min(1)
const pythonDiscoveryRules = z.object({
  command: pathPart,
  pyenv: z.object({ homeRoot: pathPart, versions: pathPart, bin: pathPart }),
  homebrew: z.object({ bins: z.array(pathPart).min(1), versionedCommand: z.string().min(1) })
})

function readDiscoveryRules(resourceRoot: string) {
  const file = readRuleFile(resourceRoot, 'pythonDiscovery.json', 'Python 자동 탐색 설정')
  if ('error' in file) throw new Error(file.error)
  try {
    const rules = pythonDiscoveryRules.parse(JSON.parse(file.text))
    return { ...rules, brewVersionedCommand: new RegExp(rules.homebrew.versionedCommand) }
  } catch {
    throw new Error('Python 자동 탐색 설정 파일의 형식이 올바르지 않습니다.')
  }
}

async function versionEntries(path: string): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), DIRECTORY_TIMEOUT_MS) })
  try {
    const names = await Promise.race([readdir(path).catch(() => []), deadline])
    return names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  } finally {
    clearTimeout(timer)
  }
}

export async function findPython(defaultPath?: string, resourceRoot = process.cwd()) {
  const { command, pyenv, homebrew, brewVersionedCommand } = readDiscoveryRules(resourceRoot)
  const firstPath = defaultPath ?? command
  const deadline = performance.now() + DISCOVERY_TIMEOUT_MS
  const status = await checkPython(firstPath, PROBE_TIMEOUT_MS)
  if (status.ok) return { path: firstPath, status }

  const versionsPath = join(process.env.PYENV_ROOT || join(homedir(), pyenv.homeRoot), pyenv.versions)
  const [versions, ...brewVersions] = await Promise.all([versionsPath, ...homebrew.bins].map(versionEntries))
  const brewPaths = homebrew.bins.flatMap((bin, index) => {
    const versioned = brewVersions[index].filter((name) => brewVersionedCommand.test(name))
    return [command, ...versioned].map((name) => join(bin, name))
  })
  const paths = [
    ...versions.map((version) => join(versionsPath, version, pyenv.bin, command)),
    ...brewPaths
  ]
  for (let offset = 0; offset < paths.length; offset += BATCH_SIZE) {
    const remaining = Math.floor(deadline - performance.now())
    if (remaining <= 0) break
    const batch = paths.slice(offset, offset + BATCH_SIZE)
    const results = await Promise.all(batch.map(async (path) => ({ path, status: await checkPython(path, Math.min(PROBE_TIMEOUT_MS, remaining)) })))
    const found = results.find((candidate) => candidate.status.ok)
    if (found) return found
  }
  return { path: firstPath, status }
}

export function pythonInstallCommand(path: string, missing: StagePythonModule[]): string {
  const command = /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
  return `${command} -m pip install ${missing.map((module) => module.toLowerCase()).join(' ')}`
}
