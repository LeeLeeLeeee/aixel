import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchFolder } from '../../src/main/watchFolder'
import { tempDir } from './helpers'

// W202: macOS lost the signal. This fs.watch gives only the ones a test sends.
const { signal, h } = vi.hoisted(() => ({ signal: { send: (_event: string, _file: string): void => undefined }, h: { afterRead: null as (() => void) | null, opened: 0, closed: 0 } }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, stat: async (path: string) => {
    const read = await original.stat(path)
    const then = h.afterRead
    h.afterRead = null
    then?.()
    return read
  } }
})
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  watch: (_dir: string, _options: object, listener: typeof signal.send) => {
    signal.send = listener
    h.opened++
    return Object.assign(new EventEmitter(), { close: () => { h.closed++ } })
  }
}))

let dir = ''
let told: string[] = []
let watcher: ReturnType<typeof watchFolder>
const put = async (path: string, text = '{}') => {
  await mkdir(join(dir, path, '..'), { recursive: true })
  await writeFile(join(dir, path), text)
}
/** The paths told of by the next look. */
const next = async () => {
  told = []
  vi.advanceTimersByTime(3000)
  await new Promise((resolve) => setTimeout(resolve, 100))
  return [...told].sort()
}

beforeEach(async () => {
  told = []
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  dir = await tempDir()
  await put('stages/01-design/draft.json')
  watcher = watchFolder(dir, 'stages', (path) => told.push(path), () => undefined)
  await new Promise((resolve) => setTimeout(resolve, 100))
})
afterEach(() => {
  watcher.close()
  vi.useRealTimers()
})

it('신호가 오지 않은 새 파일, 고친 파일, 지운 폴더를 한 번씩 알린다', async () => {
  expect(await next()).toEqual([])
  await put('stages/01-design/draft.json', '{"a":1}')
  await put('stages/02-pixel/candidates.json')
  await put('stages/02-pixel/a.png')
  await put('meta.json')
  expect(await next()).toEqual(['stages/01-design/draft.json', 'stages/02-pixel/candidates.json'])
  expect(await next()).toEqual([])
  await rm(join(dir, 'stages/02-pixel'), { recursive: true })
  expect(await next()).toEqual(['stages/02-pixel/candidates.json'])
})

it('신호로 알린 변경은 다시 알리지 않고, 닫으면 더 보지 않는다', async () => {
  await put('stages/01-design/draft.json', '{"a":1}')
  await put('stages/01-design/next-input.json')
  signal.send('change', 'stages/01-design/draft.json')
  signal.send('rename', 'stages/01-design/next-input.json')
  expect(told).toEqual(['stages/01-design/draft.json', 'stages/01-design/next-input.json'])
  expect(await next()).toEqual([])
  // Found by a look, then signalled late: once. The change after it is told of.
  await put('stages/02-pixel/draft.json')
  expect(await next()).toEqual(['stages/02-pixel/draft.json'])
  told = []
  signal.send('rename', 'stages/02-pixel/draft.json')
  expect(told).toEqual([])
  await put('stages/02-pixel/draft.json', '{"a":1}')
  signal.send('change', 'stages/02-pixel/draft.json')
  expect(told).toEqual(['stages/02-pixel/draft.json'])
  // Written and signalled just after a look read it.
  await rm(join(dir, 'stages/01-design'), { recursive: true })
  await next()
  h.afterRead = () => {
    writeFileSync(join(dir, 'stages/02-pixel/draft.json'), '{"a":333}')
    signal.send('change', 'stages/02-pixel/draft.json')
  }
  expect(await next()).toEqual(['stages/02-pixel/draft.json'])
  expect(await next()).toEqual([])
  watcher.close()
  expect(vi.getTimerCount()).toBe(0)
  await put('stages/01-design/draft.json', '{"a":22}')
  expect(await next()).toEqual([])
})

it('이미 보고 있는 폴더 안을 열고 닫을 때는 감시를 새로 켜거나 끄지 않는다', async () => {
  const { opened, closed } = h
  const inner: string[] = []
  const inside = watchFolder(join(dir, 'stages/01-design'), '', (path) => inner.push(path), () => undefined)
  expect(h.opened).toBe(opened)
  await put('stages/01-design/draft.json', '{"a":1}')
  signal.send('change', 'stages/01-design/draft.json')
  signal.send('change', 'stages/01-design-old/draft.json')
  expect(inner).toEqual(['draft.json'])
  watcher.close()
  await put('stages/01-design/draft.json', '{"a":22}')
  signal.send('change', 'stages/01-design/draft.json')
  expect(inner).toEqual(['draft.json', 'draft.json'])
  expect(h.closed).toBe(closed)
  inside.close()
  expect(h.closed).toBe(closed + 1)
})
