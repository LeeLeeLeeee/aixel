import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll } from 'vitest'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { tempDir } from './helpers'

/** Register one baseline in the current suite. Each case reopens its assets from a fresh copy. */
export function libraryBaseline<T extends Record<string, string>>(prepare: (lib: Library) => Promise<T>) {
  let dir: string | undefined
  let root: string
  let ids: T
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'aixel-baseline-'))
    const lib = await createLibrary(join(dir, 'lib'), '시험')
    root = lib.root
    ids = await prepare(lib)
  }, 120_000)
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

  return async () => {
    const copy = join(await tempDir(), 'lib')
    await cp(root, copy, { recursive: true, force: false, errorOnExist: true })
    return { lib: await openLibrary(copy), ids }
  }
}
