import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { findPython } from '../../src/core/pythonSetup'

const { readdir, probe } = vi.hoisted(() => ({
  readdir: vi.fn<(path: string) => Promise<string[]>>(),
  probe: vi.fn<(path: string) => Promise<{ stdout: string }>>()
}))
vi.mock('node:fs/promises', async (original) => ({ ...await original<typeof import('node:fs/promises')>(), readdir }))
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: probe })
}))

const pyenv = '/test/pyenv/versions'
const brew = '/opt/homebrew/bin'
const checked = () => probe.mock.calls.map(([path]) => path)

beforeEach(() => {
  vi.stubEnv('PYENV_ROOT', '/test/pyenv')
  readdir.mockReset().mockResolvedValue([])
  probe.mockReset().mockRejectedValue(new Error('no Python'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('pyenv 폴더 읽기가 멈춰도 Homebrew의 버전이 붙은 Python을 찾는다', async () => {
  vi.useFakeTimers()
  readdir.mockImplementation((path) => path === pyenv ? new Promise(() => {}) :
    Promise.resolve(path === brew ? ['python3.9', 'python3.11', 'python3.11-config'] : []))
  const found = `${brew}/python3.11`
  probe.mockImplementation(async (path) => {
    if (path === found) return { stdout: '3.11.2\n' }
    throw new Error('no Python')
  })

  const result = findPython()
  await vi.advanceTimersByTimeAsync(499)
  expect(checked()).toEqual(['python3'])
  await vi.advanceTimersByTimeAsync(1)
  await expect(result).resolves.toEqual({ path: found, status: { ok: true, version: '3.11.2' } })
  expect(checked()).toEqual(['python3', `${brew}/python3`, found, `${brew}/python3.9`])
})

it('Python 후보를 세 개씩 검사하고 통과한 묶음 뒤의 후보는 실행하지 않는다', async () => {
  readdir.mockImplementation(async (path) => path === pyenv ? ['3.9', '3.10', '3.11', '3.12'] : [])
  const first = ['3.12', '3.11', '3.10'].map((version) => `${pyenv}/${version}/bin/python3`)
  let finish!: (output: { stdout: string }) => void
  const passing = new Promise<{ stdout: string }>((resolve) => { finish = resolve })
  probe.mockImplementation(async (path) => {
    if (path === first[0]) return passing
    throw new Error('no Python')
  })

  const result = findPython()
  await vi.waitFor(() => expect(checked()).toEqual(['python3', ...first]))
  finish({ stdout: '3.12.0\n' })
  await expect(result).resolves.toEqual({ path: first[0], status: { ok: true, version: '3.12.0' } })
  expect(checked()).toEqual(['python3', ...first])
})

it('자동 탐색 설정이 없거나 깨졌으면 후보를 실행하기 전에 이유를 알린다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aixel-python-rules-'))
  try {
    await expect(findPython(undefined, root)).rejects.toThrow('Python 자동 탐색 설정 파일이 없습니다.')
    const rules = join(root, 'resources', 'rules')
    await mkdir(rules, { recursive: true })
    await writeFile(join(rules, 'pythonDiscovery.json'), '{}')
    await expect(findPython(undefined, root)).rejects.toThrow('Python 자동 탐색 설정 파일의 형식이 올바르지 않습니다.')
    expect(checked()).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
