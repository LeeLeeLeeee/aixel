import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { inject } from 'vitest'
import { exists, readJson, writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { createLibrary, type Library } from '../../src/core/library'
import { withStageLock } from '../../src/core/stageLock'

declare module 'vitest' {
  export interface ProvidedContext {
    libraryBaselines: string
  }
}

/** Workers share preparation within one run. Only the builder opens the original; cases open their own copy. */
export async function copyLibraryBaseline<T>(
  key: readonly unknown[], destination: string, prepare: (root: string) => Promise<T>
): Promise<T> {
  const folder = join(inject('libraryBaselines'), hashJson(key))
  const root = join(folder, 'lib')
  const record = join(folder, 'fixture.json')
  if (!await exists(record)) {
    await withStageLock(`${folder}.lock`, async () => {
      if (await exists(record)) return
      await rm(folder, { recursive: true, force: true })
      await writeJsonAtomic(record, await prepare(root))
    })
  }
  await cp(root, destination, { recursive: true, force: false, errorOnExist: true })
  return await readJson(record) as T
}

export async function copyPreparedLibrary<T>(
  key: readonly unknown[], destination: string, prepare: (lib: Library) => Promise<T>
): Promise<T> {
  return copyLibraryBaseline(key, destination, async (root) => prepare(await createLibrary(root, '시험')))
}
