import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { checkPython } from '../core/stages/runs'

// Importing both modules takes about 0.15 s locally. Give the default and the fallback group 2 s each.
const STARTUP_PROBE_TIMEOUT_MS = 2000

export async function findPython(defaultPath: string) {
  const status = await checkPython(defaultPath, STARTUP_PROBE_TIMEOUT_MS)
  if (status.ok) return { path: defaultPath, status }

  const versionsPath = join(process.env.PYENV_ROOT || join(homedir(), '.pyenv'), 'versions')
  const versions = await readdir(versionsPath).catch(() => [])
  const paths = [
    ...versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => join(versionsPath, version, 'bin', 'python3')),
    '/opt/homebrew/bin/python3', '/usr/local/bin/python3'
  ]
  const probes = paths.map(async (path) => ({ path, status: await checkPython(path, STARTUP_PROBE_TIMEOUT_MS) }))
  for (const probe of probes) {
    const candidate = await probe
    if (candidate.status.ok) return candidate
  }
  return { path: defaultPath, status }
}

export function pythonInstallCommand(path: string): string {
  const command = /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
  return `${command} -m pip install pillow numpy`
}
