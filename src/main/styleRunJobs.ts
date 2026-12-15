import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { StyleRedrawRequest } from '../shared/styles'
import { asString } from '../core/json'

type RedrawKey = Pick<StyleRedrawRequest, 'root' | 'assetId' | 'stageId' | 'candidateId' | 'runId'>

const active = new Map<string | symbol, { abort: AbortController; done: Promise<unknown> }>()
let stopping = false

function key(input: RedrawKey): string {
  return JSON.stringify([
    resolve(asString(input.root, '라이브러리 경로')), asString(input.assetId, '에셋 ID'),
    asString(input.stageId, '단계 ID'), asString(input.candidateId, '시안 ID'), asString(input.runId, '실행 ID')
  ])
}

export async function styleRun<T>(work: (dir: string, signal: AbortSignal) => Promise<T>, input?: RedrawKey): Promise<T> {
  const id = input ? key(input) : Symbol()
  if (stopping) throw new Error('앱을 닫는 중입니다.')
  if (active.has(id)) throw new Error('이 시안을 다시 그리고 있습니다.')
  const abort = new AbortController()
  const done = (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aixel-style-'))
    try {
      abort.signal.throwIfAborted()
      return await work(dir, abort.signal)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })()
  active.set(id, { abort, done })
  try {
    const result = await done
    abort.signal.throwIfAborted()
    return result
  } finally {
    active.delete(id)
  }
}

export function cancelStyleRedraw(input: RedrawKey): void {
  active.get(key(input))?.abort.abort()
}

export async function stopStyleRuns(): Promise<void> {
  stopping = true
  const running = [...active.values()]
  for (const { abort } of running) abort.abort()
  await Promise.allSettled(running.map(({ done }) => done))
}
