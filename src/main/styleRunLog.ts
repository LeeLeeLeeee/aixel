import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../core/fsx'
import { libraryPaths } from '../core/library'

export async function recordStyleRun<T>(
  root: string, kind: string, prompt: string, signal: AbortSignal, run: (output: (line: string) => void) => Promise<T>
): Promise<T> {
  const startedAt = new Date().toISOString()
  const dir = join(libraryPaths.styles(root), '.runs', `${startedAt.replace(/\D/g, '').slice(0, 14)}-${randomUUID()}`)
  const outputFile = join(dir, 'output.log')
  await mkdir(join(libraryPaths.styles(root), '.runs'), { recursive: true })
  await mkdir(dir, { mode: 0o700 })
  await writeFile(join(dir, 'prompt.txt'), prompt)
  await writeFile(outputFile, '')
  const status = join(dir, 'run.json')
  await writeJsonAtomic(status, { kind, state: 'running', startedAt, endedAt: null, error: null })
  let outputError: string | undefined
  const finish = (state: 'done' | 'failed' | 'canceled', error: string | null) =>
    writeJsonAtomic(status, { kind, state, startedAt, endedAt: new Date().toISOString(), error, outputError })

  let result: T
  try {
    result = await run((line) => {
      if (outputError) return
      try {
        appendFileSync(outputFile, `${line}\n`)
      } catch (error) {
        outputError = String(error)
      }
    })
    signal.throwIfAborted()
  } catch (error) {
    await finish(signal.aborted ? 'canceled' : 'failed', error instanceof Error ? error.message : String(error))
      .catch((saveError: unknown) => console.warn('화풍 실행 상태를 저장하지 못했습니다.', saveError))
    throw error
  }
  await finish('done', null)
  return result
}
