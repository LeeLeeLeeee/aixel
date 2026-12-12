import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { tempDir } from '../unit/helpers'

/** Prepare one baseline for this suite on first use. Each case reopens a fresh copy. */
export function libraryBaseline<T>(prepare: (lib: Library) => Promise<T>) {
  let dir: string | undefined
  let baseline: Promise<{ root: string; ids: T }> | undefined

  async function createBaseline() {
    dir = await mkdtemp(join(tmpdir(), 'aixel-baseline-'))
    const lib = await createLibrary(join(dir, 'lib'), '시험')
    return { root: lib.root, ids: await prepare(lib) }
  }

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  return async () => {
    const { root, ids } = await (baseline ??= createBaseline())
    const copy = join(await tempDir(), 'lib')
    await cp(root, copy, { recursive: true, force: false, errorOnExist: true })
    return { lib: await openLibrary(copy), ids: structuredClone(ids) }
  }
}
