/**
 * M33c 값 후보: a value effect's 「말로 요청」 and the effect files its Codex runs left (`src/shared/valueCandidates.ts`).
 *
 *   value-requests/<requestId>/request.json
 *   value-requests/<requestId>/runs/<runId>/work/out/candidate-N.json
 *
 * The run records in `runs/<runId>/run.json` belong to the runner (`src/main/runner/runner.ts`).
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PARAM_SPECS, STYLE_LABEL } from '../shared/effects/params'
import type { EffectFile, ProceduralStyle } from '../shared/effects/types'
import { parseEffect } from '../shared/effects/validate'
import type { RunView, ValueRequestRunTarget } from '../shared/runs'
import type { ValueCandidate } from '../shared/valueCandidates'
import { exists, readJson, writeJsonAtomic } from './fsx'

export interface ValueRequestMeta {
  schemaVersion: 1
  requestId: string
  assetId: string
  request: string
  /** The working copy when the request was made: the first run starts from it. */
  base: EffectFile
  createdAt: string
}

const REQUEST_ID = /^[0-9]{14}-[0-9a-f]{8}$/
/** Styles Codex may use: the start shapes (이동 잔상은 게임에서 안 나와 뺌, 설계 확인 항목 3). */
const CANDIDATE_STYLES: ProceduralStyle[] = ['ring', 'dust', 'sparks', 'slash', 'lines', 'orb', 'streak']

export const valueRequestsDir = (root: string): string => join(resolve(root), 'value-requests')
export const valueRequestDir = (root: string, requestId: string): string => join(valueRequestsDir(root), requestId)
export const valueRunsDir = (root: string, requestId: string): string => join(valueRequestDir(root, requestId), 'runs')
export const valueRunFolder = (root: string, requestId: string, runId: string): string => join(valueRunsDir(root, requestId), runId)

export const isValueRequestId = (value: unknown): value is string => typeof value === 'string' && REQUEST_ID.test(value)
export const valueCandidateId = (runId: string, n: number): string => `${runId}-${n}`

export async function createValueRequest(root: string, input: { assetId: string; request: string; base: EffectFile }): Promise<ValueRequestMeta> {
  const words = input.request.trim()
  if (!words) throw new Error('요청 글을 적어 주세요')
  const base = parseEffect(input.base)
  if (!base.ok) throw new Error(`작업본을 읽지 못했습니다: ${base.problems[0]}`)
  const createdAt = new Date().toISOString()
  const requestId = `${createdAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
  const meta: ValueRequestMeta = { schemaVersion: 1, requestId, assetId: input.assetId, request: words, base: base.value, createdAt }
  await mkdir(valueRunsDir(root, requestId), { recursive: true })
  await writeJsonAtomic(join(valueRequestDir(root, requestId), 'request.json'), meta)
  return meta
}

export async function readValueRequest(root: string, requestId: string): Promise<ValueRequestMeta | null> {
  if (!isValueRequestId(requestId)) return null
  const file = join(valueRequestDir(root, requestId), 'request.json')
  if (!(await exists(file))) return null
  const raw = await readJson(file) as Partial<ValueRequestMeta> | null
  if (!raw || typeof raw.assetId !== 'string' || typeof raw.request !== 'string' || typeof raw.createdAt !== 'string') return null
  const base = parseEffect(raw.base)
  if (!base.ok) return null
  return { schemaVersion: 1, requestId, assetId: raw.assetId, request: raw.request, base: base.value, createdAt: raw.createdAt }
}

/** The asset's newest request, or null. */
export async function latestValueRequest(root: string, assetId: string): Promise<ValueRequestMeta | null> {
  const dir = valueRequestsDir(root)
  if (!(await exists(dir))) return null
  const ids = (await readdir(dir)).filter(isValueRequestId).sort().reverse()
  for (const id of ids) {
    const meta = await readValueRequest(root, id).catch(() => null)
    if (meta?.assetId === assetId) return meta
  }
  return null
}

function paramLines(): string[] {
  return CANDIDATE_STYLES.map((style) => `- ${style} (${STYLE_LABEL[style]}): ${PARAM_SPECS[style].map((s) => `${s.key} ${s.min}–${s.max}${s.unit}`).join(', ')}`)
}

/**
 * The prompt of one value run: the guide, the request, the file to start from and where the candidates go.
 * `from` is the candidate a 다시 요청 starts from (its file), else the request's base.
 */
export async function valueRequestPrompt(
  resourceRoot: string, meta: ValueRequestMeta, task: { count: number; reason?: string }, workDir: string, from: EffectFile | null
): Promise<string> {
  const guide = await readFile(join(resourceRoot, 'resources', 'stages', 'effect-values.md'), 'utf8')
  const out = join(resolve(workDir), 'out')
  await mkdir(out, { recursive: true })
  const startFile = join(resolve(workDir), 'start.json')
  await writeJsonAtomic(startFile, from ?? meta.base)
  return [
    '## 이번 요청',
    `- 요청: ${meta.request}`,
    ...(task.reason ? [`- 다시 요청한 이유: ${task.reason}`] : []),
    `- 시작 값: "${startFile}"${from ? ' (사람이 고른 후보)' : ' (지금 작업본)'}`,
    `- 서로 다른 후보 ${task.count}개`,
    ...Array.from({ length: task.count }, (_, i) => `   - 후보 ${i + 1}: "${join(out, `candidate-${i + 1}.json`)}"`),
    '',
    '## 층 종류와 값 범위',
    ...paramLines(),
    '',
    guide.trim()
  ].join('\n')
}

const isFile = async (path: string): Promise<boolean> => (await exists(path)) && (await lstat(path)).isFile()

/** How many `candidate-N.json` the run left, counting up from 1 (a gap ends it). */
export async function valueOutputCount(outDir: string, max: number): Promise<number> {
  let n = 0
  while (n < max && (await isFile(join(outDir, `candidate-${n + 1}.json`)))) n++
  return n
}

/** Reads one candidate file. Out-of-range values or an unknown shape give a problem line instead of a file. */
export async function readValueCandidateFile(path: string, keep: EffectFile): Promise<{ file: EffectFile | null; problem: string | null; note: string }> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return { file: null, problem: 'JSON으로 읽지 못했습니다', note: '' }
  }
  // Codex does not choose the asset's id and name; the working copy keeps them.
  const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const note = typeof record.description === 'string' ? record.description.slice(0, 300) : ''
  const parsed = parseEffect({ ...record, version: 2, id: keep.id, name: keep.name, description: note })
  if (!parsed.ok) return { file: null, problem: parsed.problems.slice(0, 3).join(' · '), note }
  const trail = parsed.value.layers.find((layer) => layer.style === 'trail')
  if (trail) return { file: null, problem: `${trail.id}: 이동 잔상은 게임에서 나오지 않아 쓰지 않습니다`, note }
  return { file: parsed.value, problem: null, note }
}

/** Candidates of the request's done runs, newest run first, then by N. */
export async function readValueCandidates(root: string, meta: ValueRequestMeta, runs: RunView<ValueRequestRunTarget>[]): Promise<ValueCandidate[]> {
  const out: ValueCandidate[] = []
  for (const run of runs) {
    if (run.state !== 'done' || run.task.kind !== 'valueCandidates') continue
    const dir = join(valueRunFolder(root, meta.requestId, run.runId), 'work', 'out')
    const count = await valueOutputCount(dir, run.task.count)
    for (let index = 1; index <= count; index++) {
      const read = await readValueCandidateFile(join(dir, `candidate-${index}.json`), meta.base)
      out.push({ id: valueCandidateId(run.runId, index), runId: run.runId, runNumber: run.number, index, ...read, reason: run.task.reason ?? null })
    }
  }
  return out
}

/** The file of one candidate (`<runId>-<N>`), for a 다시 요청 that starts from it. */
export async function readValueCandidate(root: string, meta: ValueRequestMeta, candidateId: string): Promise<EffectFile | null> {
  const m = /^([0-9]{14}-[0-9a-f]{8})-(\d+)$/.exec(candidateId)
  if (!m) return null
  const path = join(valueRunFolder(root, meta.requestId, m[1]), 'work', 'out', `candidate-${m[2]}.json`)
  if (!(await isFile(path))) return null
  return (await readValueCandidateFile(path, meta.base)).file
}
