import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createLibrary, libraryPaths, openLibrary } from '../../src/core/library'

it('새 보관함에만 앱 이름을 적고 기존 보관함의 표시는 그대로 둔다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aixel-library-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { info } = await createLibrary(root)
  const file = libraryPaths.info(root)
  expect((await openLibrary(root)).info.app).toBe('aixel')
  for (const app of [undefined, 'other']) {
    const original = JSON.stringify({ ...info, app })
    await writeFile(file, original)
    expect((await openLibrary(root)).info.app).toBe(app)
    expect(await readFile(file, 'utf8')).toBe(original)
  }
})
