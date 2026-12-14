import { constants } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths, openLibrary } from '../../src/core/library'

/** Pass the onboarding library as `source` to exercise a private copy. */
export async function prepareTaskFixture(name: string, source?: string) {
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

/** Each invocation reads the latest plan so a test can change the response between requests. */
export async function prepareFakeAi(dir: string) {
  const bin = join(dir, 'bin')
  const planFile = join(dir, 'plan.json')
  const setPlan = (plan: object) => writeFile(planFile, JSON.stringify(plan))
  const codex = join(dir, 'codex-account')
  const claude = join(dir, 'claude-account')
  await Promise.all([mkdir(bin), mkdir(codex), mkdir(claude), setPlan({ edits: [] })])
  await Promise.all(['codex', 'claude'].map((tool) => writeFile(join(bin, tool),
    '#!/bin/sh\nFAKE_PLAN="$(cat "$AIXEL_FAKE_PLAN_FILE")" exec node "$AIXEL_FAKE_CLI" "$@"\n', { mode: 0o755 })))
  return {
    setPlan,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      CODEX_HOME: codex,
      CLAUDE_CONFIG_DIR: claude,
      AIXEL_FAKE_PLAN_FILE: planFile,
      AIXEL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs')
    }
  }
}
