import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { StyleInferenceCancelInput, StyleRedrawRequest } from '../shared/styles'
import { asString } from '../shared/json'
import { parseStyleTarget } from '../core/styleValues'

type RedrawKey = Pick<StyleRedrawRequest, 'root' | 'assetId' | 'stageId' | 'candidateId' | 'runId'>
type JobKey = { id: string; duplicateError: string }

const active = new Map<string | symbol, { abort: AbortController; done: Promise<unknown> }>()
let stopping = false

export function redrawJobKey(input: RedrawKey, kind: 'redraw' | 'pixelize' = 'redraw'): JobKey {
  const id = JSON.stringify([
    kind, resolve(asString(input.root, '라이브러리 경로')), asString(input.assetId, '에셋 ID'),
    asString(input.stageId, '단계 ID'), asString(input.candidateId, '시안 ID'), asString(input.runId, '실행 ID')
  ])
  return { id, duplicateError: kind === 'redraw' ? '이 시안의 이미지를 개선하고 있습니다.' : '이 시안을 픽셀화하고 있습니다.' }
}

export function inferJobKey(input: StyleInferenceCancelInput): JobKey {
  const id = JSON.stringify([
    'infer', resolve(asString(input.root, '라이브러리 경로')), parseStyleTarget(input.target), asString(input.runId, '실행 ID')
  ])
  return { id, duplicateError: '이 화풍 요청을 처리하고 있습니다.' }
}

export async function styleRun<T>(work: (dir: string, signal: AbortSignal) => Promise<T>, key?: JobKey): Promise<T> {
  const id = key?.id ?? Symbol()
  if (stopping) throw new Error('앱을 닫는 중입니다.')
  if (key && active.has(id)) throw new Error(key.duplicateError)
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
  } catch (error) {
    abort.signal.throwIfAborted()
    throw error
  } finally {
    active.delete(id)
  }
}

export function cancelStyleRedraw(input: RedrawKey): void {
  active.get(redrawJobKey(input).id)?.abort.abort()
}

export async function cancelStylePixelization(input: RedrawKey): Promise<void> {
  const job = active.get(redrawJobKey(input, 'pixelize').id)
  if (!job) return
  job.abort.abort()
  await Promise.allSettled([job.done])
}

export async function cancelStyleInference(input: StyleInferenceCancelInput): Promise<void> {
  const job = active.get(inferJobKey(input).id)
  if (!job) return
  job.abort.abort()
  await Promise.allSettled([job.done])
}

export function stopStyleRuns(): Promise<void> | undefined {
  stopping = true
  const running = [...active.values()]
  for (const { abort } of running) abort.abort()
  if (!running.length) return undefined
  return Promise.allSettled(running.map(({ done }) => done)).then(() => undefined)
}
