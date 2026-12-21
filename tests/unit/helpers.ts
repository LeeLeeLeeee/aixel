import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'

registerBuiltinMethods()

const dirs: string[] = []
const tempWork = new Set<Promise<unknown>>()

// Vitest can time out an async test without stopping writes to its fixture.
export function finishBeforeTempCleanup(work: () => Promise<void>): () => Promise<void> {
  return async () => {
    const result = work()
    tempWork.add(result)
    try {
      await result
    } finally {
      tempWork.delete(result)
    }
  }
}

afterEach(async () => {
  await Promise.allSettled(tempWork)
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-test-'))
  dirs.push(dir)
  return dir
}

export async function tempLibrary(gameId?: string): Promise<Library> {
  const lib = await createLibrary(join(await tempDir(), 'lib'), '시험')
  if (gameId) await writeTestProfile(lib, gameId)
  return lib
}

export async function writeTestProfile(lib: Library, gameId: string, version = 1): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
    schemaVersion: 1, gameId, version, view: 'side', camera: 'side', tileSize: null, palette: null,
    style: null, referenceHeight: null, characters: [], items: []
  })
}

export const RED = '#c0602e'
export const DARK = '#14121a'

/** 6×4 picture: a dark 2×2 block at (1,1) and one red cell at (4,2). */
export async function writeSamplePng(dir: string, name = '기준그림.png'): Promise<string> {
  const image = blankImage(6, 4)
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) setPixel(image, x, y, DARK)
  setPixel(image, 4, 2, RED)
  const path = join(dir, name)
  await writeFile(path, encodePng(image))
  return path
}
