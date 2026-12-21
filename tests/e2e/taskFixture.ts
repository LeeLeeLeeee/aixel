import { expect, test, type ElectronApplication } from '@playwright/test'
import { constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths, openLibrary } from '../../src/core/library'
import { PREREQS, requirePrereqs } from '../testPrereqs'

export const onboarding = PREREQS.onboarding.value(process.env)

/** Hold one IPC reply, or all overlapping replies, while the test checks the UI. */
export async function pauseIpc(app: ElectronApplication, channel: string, { before = false, error, all = false }: {
  before?: boolean; error?: string; all?: boolean
} = {}) {
  const release = `test:resume:${channel}`
  await app.evaluate(({ ipcMain }, { channel, release, before, error, all }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const original = handlers.get(channel)
    if (!original) throw new Error(`Missing IPC handler: ${channel}`)
    const restore = () => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, original)
    }
    let pending: Promise<void> | undefined
    const hold = () => pending ??= new Promise<void>((resolve) => ipcMain.once(release, () => {
      if (all) restore()
      resolve()
    }))
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (...args) => {
      if (!all) restore()
      if (before) await hold()
      const reply = await original(...args)
      if (!before) await hold()
      if (error) throw new Error(error)
      return reply
    })
  }, { channel, release, before, error, all })
  return {
    wait: (timeout?: number) => expect.poll(() => app.evaluate(({ ipcMain }, event) => ipcMain.listenerCount(event), release), { timeout }).toBe(1),
    resume: () => app.evaluate(({ ipcMain }, event) => { ipcMain.emit(event) }, release)
  }
}

export async function writeTestSettings(userData: string, settings: object = {}): Promise<void> {
  await mkdir(userData, { recursive: true })
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON, ...settings }))
}

/** Pass the onboarding library as `source` to exercise a private copy. */
export async function prepareTaskFixture(name: string, source?: string) {
  // A spec that copies the onboarding sample declares it (requirePrereqs); one that does not fails here, never skips.
  if (source === onboarding) test.skip(!requirePrereqs('onboarding').onboarding, 'W69 온보딩 견본이 없어 건너뜀(AIXEL_TEST_SKIP_MISSING)')
  const dir = await mkdtemp(join(tmpdir(), 'aixel-e2e-task-'))
  const dispose = () => rm(dir, { recursive: true, force: true })
  try {
    const root = join(dir, 'library')
    if (source) {
      await cp(source, root, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        async filter(path) {
          if ((await lstat(path)).isSymbolicLink()) throw new Error(`시험용 라이브러리 원본에 심볼릭 링크가 있습니다: ${path}`)
          return true
        }
      })
    }
    const library = source ? await openLibrary(root) : await createLibrary(root, name)
    const userData = join(dir, 'user')
    const { AIXEL_USER_DATA: _userDataOverride, ...testEnv } = process.env
    const env = { ...testEnv, AIXEL_LIBRARY: library.root }
    return {
      library,
      userData,
      launch: { args: ['.', `--user-data-dir=${userData}`], env },
      bundleDir: (assetId: string) => libraryPaths.export(library.root, assetId),
      dispose
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

/** Give a test its own installed rule files and keep its Python scripts and dependencies available. */
export async function appWithRules(dir: string, change: (rules: string) => Promise<void>): Promise<string> {
  await mkdir(dir)
  await Promise.all([
    ...['package.json', 'out', 'resources'].map((entry) => cp(resolve(entry), join(dir, entry), { recursive: true })),
    ...['node_modules', 'python'].map((entry) => symlink(resolve(entry), join(dir, entry), 'dir'))
  ])
  await change(join(dir, 'resources', 'rules'))
  return dir
}

export interface FakeAiCall { kind: string; prompt: string; images: string[]; pid: number; cwd: string; tool?: string; model?: string; effort?: string; timeout?: string }

/** Each invocation reads the latest plan so a test can change the response between requests. */
export async function prepareFakeAi(dir: string) {
  const bin = join(dir, 'bin')
  const planFile = join(dir, 'plan.json')
  const styleCallsFile = join(dir, 'style-calls.jsonl')
  const setPlan = (plan: object) => writeFile(planFile, JSON.stringify(plan))
  const codex = join(dir, 'codex-account')
  const claude = join(dir, 'claude-account')
  await Promise.all([mkdir(bin), mkdir(codex), mkdir(claude), setPlan({ edits: [] }), writeFile(styleCallsFile, '')])
  await Promise.all(['codex', 'claude', 'agy'].map((tool) => writeFile(join(bin, tool),
    '#!/bin/sh\nFAKE_PLAN="$(cat "$AIXEL_FAKE_PLAN_FILE")" exec node "$AIXEL_FAKE_CLI" "$@"\n', { mode: 0o755 })))
  return {
    setPlan,
    async styleCalls(): Promise<FakeAiCall[]> {
      const log = await readFile(styleCallsFile, 'utf8')
      return log.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    },
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      CODEX_HOME: codex,
      CLAUDE_CONFIG_DIR: claude,
      AIXEL_FAKE_PLAN_FILE: planFile,
      AIXEL_FAKE_STYLE_CALLS: styleCallsFile,
      AIXEL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs')
    }
  }
}
