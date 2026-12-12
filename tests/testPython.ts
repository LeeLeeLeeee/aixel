import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'

export function testPythonCandidates(configured: string | undefined, home = homedir()): string[] {
  const root = join(home, '.pyenv', 'versions')
  let versions: string[] = []
  try {
    versions = readdirSync(root)
  } catch {
    // pyenv is optional.
  }
  return [
    configured?.trim(),
    'python3',
    ...versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => join(root, version, 'bin', 'python3')),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3'
  ].filter((candidate): candidate is string => !!candidate)
}

export function findTestPython(candidates: readonly string[]): string | undefined {
  for (const candidate of new Set(candidates)) {
    const command = candidate.includes(sep) ? resolve(candidate) : candidate
    const probe = spawnSync(command, ['-c', 'import PIL, numpy, sys; print(sys.executable)'], {
      encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL'
    })
    if (probe.status !== 0) continue
    const executable = probe.stdout.trim().split(/\r?\n/).at(-1)
    if (executable && isAbsolute(executable)) {
      // Keep explicit paths, which may be wrappers. For PATH commands, pin the interpreter behind any pyenv shim.
      return isAbsolute(command) ? command : executable
    }
  }
  return undefined
}

export function useTestPython(): void {
  const python = findTestPython(testPythonCandidates(process.env.AIXEL_TEST_PYTHON))
  if (!python) {
    throw new Error('시험에 쓸 파이썬을 찾지 못했습니다. ' +
      'Pillow와 NumPy가 있는 파이썬을 AIXEL_TEST_PYTHON에 적어 주세요. 단계 스크립트를 쓰는 시험이 그 파이썬으로 돕니다.')
  }
  process.env.AIXEL_TEST_PYTHON = python
}
