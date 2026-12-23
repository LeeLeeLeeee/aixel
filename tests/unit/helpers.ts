import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import type { AssetHandle } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { Grid } from '../../src/core/methods/pixel/tools'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import type { StageTarget, StageView } from '../../src/shared/stages'

registerBuiltinMethods()

export const stageTarget = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })

export function draftHash(view: StageView): string {
  if (!view.draft) throw new Error(`${view.def.id}: 작업본이 없습니다`)
  return view.draft.documentHash
}

export const blankGrid = (width: number, height: number): Grid => ({ width, height, cells: new Array<string | null>(width * height).fill(null) })

interface TempScope {
  dirs: string[]
  work: Set<Promise<void>>
}

function newTempScope(): TempScope {
  return { dirs: [], work: new Set() }
}

const tracked = new AsyncLocalStorage<TempScope>()
let current = newTempScope()

// Vitest can time out an async test without stopping writes to its fixture.
export function finishBeforeTempCleanup(work: () => Promise<void>): () => Promise<void> {
  return async () => {
    const scope = tracked.getStore() ?? current
    const result = tracked.run(scope, work)
    scope.work.add(result)
    try {
      await result
    } finally {
      scope.work.delete(result)
    }
  }
}

export async function cleanTempDirs(): Promise<void> {
  // A timed-out cleanup can still be waiting when the next test starts.
  const done = current
  current = newTempScope()
  await Promise.allSettled(done.work)
  await Promise.all(done.dirs.map((d) => rm(d, { recursive: true, force: true })))
}

afterEach(cleanTempDirs)

export async function tempDir(): Promise<string> {
  const scope = tracked.getStore() ?? current
  const dir = await mkdtemp(join(tmpdir(), 'aixel-test-'))
  scope.dirs.push(dir)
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
