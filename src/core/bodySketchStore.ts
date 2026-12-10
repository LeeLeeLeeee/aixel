/**
 * M28 S2 그림으로 새 몸 틀: the library's body sketches and the pictures their Codex runs left.
 *
 *   mannequin/sketches/<sketchId>/sketch.json
 *   mannequin/sketches/<sketchId>/runs/<runId>/work/out/candidate-N.png, candidate-N.json
 *
 * The run records in `runs/<runId>/run.json` belong to the runner (`src/main/runner/runner.ts`).
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readBodySketchStructure, type BodySketchStructure } from '../shared/bodySketch'
import { sketchColours } from '../shared/bodySketchColours'
import { readBodyPlan } from '../shared/bodyPlan'
import { buildBodyPlan } from '../shared/partsToBody'
import type { BodySketchCandidate, BodySketchRead } from '../shared/bodySketchRuns'
import type { RunView, BodySketchRunTarget } from '../shared/runs'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { blankImage, encodePng, parseHex } from './png'
import { sketchToBody } from './sketchToBody'

export interface BodySketchMeta {
  schemaVersion: 1
  sketchId: string
  label: string
  request: string
  createdAt: string
}

const SKETCH_ID = /^[0-9]{14}-[0-9a-f]{8}$/
/** Colours listed in the guide: more than any side-view body here needs, all chromatic (no grey). */
const LISTED_COLOURS = 24

export const sketchesDir = (root: string): string => join(resolve(root), 'mannequin', 'sketches')
export const sketchDir = (root: string, sketchId: string): string => join(sketchesDir(root), sketchId)
export const sketchRunsDir = (root: string, sketchId: string): string => join(sketchDir(root, sketchId), 'runs')
export const sketchRunFolder = (root: string, sketchId: string, runId: string): string => join(sketchRunsDir(root, sketchId), runId)
/** The folder the run's Codex works in; its pictures go to `out/`. */
export const sketchOutDir = (root: string, sketchId: string, runId: string): string => join(sketchRunFolder(root, sketchId, runId), 'work', 'out')

export function isSketchId(value: unknown): value is string {
  return typeof value === 'string' && SKETCH_ID.test(value)
}

function assertSketchId(sketchId: string): void {
  if (!isSketchId(sketchId)) throw new Error('몸 그림 id가 올바르지 않습니다')
}

export async function createBodySketch(root: string, label: string, request: string): Promise<BodySketchMeta> {
  const name = label.trim()
  const words = request.trim()
  if (!name) throw new Error('몸 틀 이름을 적어 주세요')
  if (!words) throw new Error('몸 설명을 적어 주세요')
  const createdAt = new Date().toISOString()
  const sketchId = `${createdAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
  const meta: BodySketchMeta = { schemaVersion: 1, sketchId, label: name, request: words, createdAt }
  await mkdir(sketchRunsDir(root, sketchId), { recursive: true })
  await writeJsonAtomic(join(sketchDir(root, sketchId), 'sketch.json'), meta)
  return meta
}

export async function readBodySketch(root: string, sketchId: string): Promise<BodySketchMeta | null> {
  if (!isSketchId(sketchId)) return null
  const file = join(sketchDir(root, sketchId), 'sketch.json')
  if (!(await exists(file))) return null
  const raw = await readJson(file)
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Partial<BodySketchMeta>
  if (typeof r.label !== 'string' || typeof r.request !== 'string' || typeof r.createdAt !== 'string') return null
  return { schemaVersion: 1, sketchId, label: r.label, request: r.request, createdAt: r.createdAt }
}

/** Every sketch with a readable sketch.json, newest first. */
export async function listBodySketches(root: string): Promise<BodySketchMeta[]> {
  const dir = sketchesDir(root)
  if (!(await exists(dir))) return []
  const metas = await Promise.all((await readdir(dir)).filter(isSketchId).map((id) => readBodySketch(root, id).catch(() => null)))
  return metas.filter((m): m is BodySketchMeta => m !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** The prompt of one sketch run: the stage guide, the body, the colours and where the files go. */
export async function bodySketchPrompt(
  resourceRoot: string, meta: BodySketchMeta, task: { count: number; reason?: string }, workDir: string
): Promise<string> {
  const guide = await readFile(join(resourceRoot, 'resources', 'stages', 'body-sketch.md'), 'utf8')
  const out = join(resolve(workDir), 'out')
  await mkdir(out, { recursive: true })
  const { count } = task
  const files = Array.from({ length: count }, (_, i) => `   - 그림 ${i + 1}: "${join(out, `candidate-${i + 1}.png`)}", 구조 글 "${join(out, `candidate-${i + 1}.json`)}"`)
  return [
    '## 이번 요청',
    `- 이름: ${meta.label}`,
    `- 몸: ${meta.request}`,
    ...(task.reason ? [`- 다시 요청한 이유: ${task.reason}`] : []),
    `- 서로 다른 안 ${count}장`,
    `- 부위 색(앞에서부터 차례로 씁니다): ${sketchColours(LISTED_COLOURS).join(' ')}`,
    '',
    '## 순서',
    `1. 내장 이미지 생성 도구 image_gen으로 아래 「그림 규칙」에 맞는 그림 ${count}장을 그립니다.`,
    '2. 도구가 돌려준 PNG 경로를 확인합니다. 생성 원본은 보통 CODEX_HOME 아래 generated_images에 있습니다.',
    '3. 파일 보기 도구로 그림을 열어 옆모습, 흰 배경, 부위 색을 확인하고, 원본 크기 그대로 셸에서 아래 PNG 경로로 복사합니다.',
    '4. 그림마다 그 그림을 보고 「구조 글」을 같은 번호의 JSON으로 씁니다. 좌표는 그 PNG의 픽셀입니다.',
    ...files,
    '5. 끝나면 남긴 파일을 알려 줍니다. 그리기나 저장이 막히면 어느 단계에서 왜 막혔는지 마지막 답에 남깁니다.',
    '',
    guide.trim()
  ].join('\n')
}

const pngSize = (bytes: Uint8Array): { width: number; height: number } => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 24 || view.getUint32(12) !== 0x49484452) throw new Error('PNG가 아닙니다')
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

const isFile = async (path: string): Promise<boolean> => (await exists(path)) && (await lstat(path)).isFile()

/** How many `candidate-N.png` the run left, counting up from 1 (a gap ends it). */
export async function sketchOutputCount(outDir: string, max: number): Promise<number> {
  let n = 0
  while (n < max && (await isFile(join(outDir, `candidate-${n + 1}.png`)))) n++
  return n
}

export const candidateId = (runId: string, index: number): string => `${runId}-${index}`

function parseCandidateId(id: string): { runId: string; index: number } | null {
  const m = /^([0-9]{14}-[0-9a-f]{8})-([1-9][0-9]*)$/.exec(id)
  if (!m) return null
  return { runId: m[1], index: Number(m[2]) }
}

async function readStructure(file: string): Promise<{ structure: BodySketchStructure | null; raw: unknown; problem: string | null }> {
  if (!(await isFile(file))) return { structure: null, raw: null, problem: '구조 글이 없습니다' }
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return { structure: null, raw: null, problem: '구조 글이 JSON이 아닙니다' }
  }
  try {
    return { structure: readBodySketchStructure(raw), raw, problem: null }
  } catch (error) {
    return { structure: null, raw, problem: error instanceof Error ? error.message : String(error) }
  }
}

function readParts(bytes: Uint8Array, raw: unknown): BodySketchRead {
  const { input, fallback } = sketchToBody(bytes, raw)
  const { width, height, parts, skeleton } = input
  const document = buildBodyPlan(input, { label: '그림 후보' }, null, 'body')
  const plan = readBodyPlan(document, '그림 후보')
  // Each paired limb is mirrored by the plan. Count the written near side just once.
  const legPairs = Object.values(plan.chains).filter(([id]) => plan.parts.some((p) => p.id === id && p.side === 'l')).length
  const mask = blankImage(width, height)
  const colours = sketchColours(parts.length + 2).slice(2).map((colour) => [...parseHex(colour), 192])
  parts.forEach((part, i) => {
    for (const { x, y } of part.cells) mask.data.set(colours[i], (y * width + x) * 4)
  })
  return {
    width, height, mask: `data:image/png;base64,${encodePng(mask).toString('base64')}`, legPairs,
    bones: skeleton.bones.map(({ id, pivot }) => ({ a: pivot, b: skeleton.tips[id] })),
    fallback: parts.filter((part) => fallback.includes(part.id)).map((part) => part.label)
  }
}

/** The candidates of the sketch's done runs (`runs` newest first). A broken file spoils only its own candidate. */
export async function readSketchCandidates(root: string, sketchId: string, runs: RunView<BodySketchRunTarget>[]): Promise<BodySketchCandidate[]> {
  assertSketchId(sketchId)
  const list: BodySketchCandidate[] = []
  for (const run of runs) {
    if (run.state !== 'done' || run.task.kind !== 'bodySketch') continue
    const out = sketchOutDir(root, sketchId, run.runId)
    const count = await sketchOutputCount(out, run.task.count)
    for (let index = 1; index <= count; index++) {
      let bytes: Buffer | undefined
      let size = { width: 0, height: 0 }
      let pngProblem: string | null = null
      try {
        bytes = await readFile(join(out, `candidate-${index}.png`))
        size = pngSize(bytes)
      } catch {
        pngProblem = bytes ? 'PNG가 아닙니다' : '후보 그림을 읽지 못했습니다'
      }
      const { structure, raw, problem } = await readStructure(join(out, `candidate-${index}.json`))
      let read: BodySketchRead | null = null
      let readProblem = pngProblem ?? problem
      if (bytes && !readProblem && structure) {
        try {
          read = readParts(bytes, raw)
        } catch (error) {
          readProblem = error instanceof Error ? error.message : String(error)
        }
      }
      list.push({
        id: candidateId(run.runId, index), sketchId, runId: run.runId, runNumber: run.number, index,
        png: bytes && !pngProblem ? `data:image/png;base64,${bytes.toString('base64')}` : '', ...size,
        structure: pngProblem ? null : structure, read, problem: readProblem, reason: run.task.reason ?? null
      })
    }
  }
  return list
}

/** One candidate's files for S1's `startBodyPlanFromSketch`: the PNG bytes and the structure as written. */
export async function readBodySketchCandidate(root: string, sketchId: string, id: string): Promise<{ png: Uint8Array; structure: unknown }> {
  assertSketchId(sketchId)
  const parsed = parseCandidateId(id)
  if (!parsed) throw new Error('후보 id가 올바르지 않습니다')
  const out = sketchOutDir(root, sketchId, parsed.runId)
  const png = join(out, `candidate-${parsed.index}.png`)
  if (!(await isFile(png))) throw new Error('후보 그림이 없습니다')
  const { raw, problem } = await readStructure(join(out, `candidate-${parsed.index}.json`))
  if (raw === null) throw new Error(`읽지 못함: ${problem}`)
  return { png: new Uint8Array(await readFile(png)), structure: raw }
}
