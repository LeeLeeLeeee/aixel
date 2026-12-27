import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { withStageLock } from '../../src/core/stageLock'

const fail = vi.hoisted(() => ({ codes: [] as string[] }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, mkdir: async (...args: Parameters<typeof fs.mkdir>) => {
    // The owner's mark inside the lock folder, as another process removes the folder.
    if (fail.codes.length && /\.lock\/\d+-/.test(String(args[0]))) {
      const code = fail.codes.shift()!
      await fs.rmdir(join(String(args[0]), '..'))
      throw Object.assign(new Error(`${code}: mkdir`), { code })
    }
    return fs.mkdir(...args)
  } }
})

let dir = ''
afterEach(async () => { fail.codes = []; await rm(dir, { recursive: true, force: true }) })

it('잠금 폴더가 지워지는 순간과 겹치면(ENOENT, macOS의 EINVAL) 다시 잡는다', async () => {
  dir = await mkdtemp(join(tmpdir(), 'aixel-lock-'))
  fail.codes = ['EINVAL', 'ENOENT', 'EINVAL']
  expect(await withStageLock(join(dir, '.lock'), async () => readdir(dir))).toEqual(['.lock'])
  expect(fail.codes).toEqual([])
  expect(await readdir(dir)).toEqual([])
})

it('다른 오류는 그대로 알리고 잠금을 남기지 않는다', async () => {
  dir = await mkdtemp(join(tmpdir(), 'aixel-lock-'))
  fail.codes = ['EACCES']
  await expect(withStageLock(join(dir, '.lock'), async () => 0)).rejects.toMatchObject({ code: 'EACCES' })
  expect(await readdir(dir)).toEqual([])
})
