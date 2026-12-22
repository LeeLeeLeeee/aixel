import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { libraryPaths } from '../../src/core/library'
import { recordStyleRun } from '../../src/main/styleRunLog'
import { tempLibrary } from './helpers'

it.each(['done', 'failed', 'canceled'] as const)('keeps the style request and raw reply after %s', async (state) => {
  const lib = await tempLibrary()
  const abort = new AbortController()
  const run = recordStyleRun(lib.root, '시험 그림', '나무 등불', abort.signal, async (output) => {
    output('{"type":"reply","text":"등불"}')
    if (state === 'canceled') abort.abort(new Error('사람이 취소했습니다.'))
    abort.signal.throwIfAborted()
    if (state === 'failed') throw new Error('그림을 읽을 수 없습니다.')
    return '그림'
  })
  if (state === 'done') await expect(run).resolves.toBe('그림')
  else await expect(run).rejects.toThrow(state === 'failed' ? '그림을 읽을 수 없습니다.' : '사람이 취소했습니다.')
  const history = join(libraryPaths.styles(lib.root), '.runs')
  const [id] = await readdir(history)
  const folder = join(history, id)
  expect(await readFile(join(folder, 'prompt.txt'), 'utf8')).toBe('나무 등불')
  expect(await readFile(join(folder, 'output.log'), 'utf8')).toBe('{"type":"reply","text":"등불"}\n')
  expect(JSON.parse(await readFile(join(folder, 'run.json'), 'utf8'))).toMatchObject({
    kind: '시험 그림', state, startedAt: expect.any(String), endedAt: expect.any(String),
    error: state === 'done' ? null : state === 'failed' ? '그림을 읽을 수 없습니다.' : '사람이 취소했습니다.'
  })
})
