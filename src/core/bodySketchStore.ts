/**
 * M28 S2 그림으로 새 몸 틀: the library's body sketches and the pictures their Codex runs left.
 *
 *   mannequin/sketches/<sketchId>/sketch.json
 *   mannequin/sketches/<sketchId>/runs/<runId>/work/out/candidate-N.png, candidate-N-volume.png, candidate-N.json
 *
 * The run records in `runs/<runId>/run.json` belong to the runner (`src/main/runner/runner.ts`).
 */
import { drawingLimit } from './ai/drawingLimit'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readBodySketchStructure, type BodySketchStructure, type BodySketchViewAngle } from '../shared/bodySketch'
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
  view?: BodySketchViewAngle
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

export async function createBodySketch(root: string, label: string, request: string, view?: BodySketchViewAngle): Promise<BodySketchMeta> {
  const name = label.trim()
  const words = request.trim()
  if (!name) throw new Error('몸 틀 이름을 적어 주세요')
  if (!words) throw new Error('몸 설명을 적어 주세요')
  const createdAt = new Date().toISOString()
  const sketchId = `${createdAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
  const meta: BodySketchMeta = { schemaVersion: 1, sketchId, label: name, request: words, createdAt, ...(view === 'front' || view === 'side' ? { view } : {}) }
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
  return { schemaVersion: 1, sketchId, label: r.label, request: r.request, createdAt: r.createdAt, ...(r.view === 'front' || r.view === 'side' ? { view: r.view } : {}) }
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
  const front = meta.view === 'front'
  const guide = (await readFile(join(resourceRoot, 'resources', 'stages', 'body-sketch.md'), 'utf8'))
    .replace('{{viewRules}}', front
      ? '- 정확히 정면인 사람형 전신입니다. 두 팔을 좌우로 수평하게 벌린 T자, 두 다리는 어깨 너비로 벌립니다. 양쪽 위팔, 아래팔, 손, 위다리, 아래다리, 발이 각각 보이게 그립니다.\n- 좌우 부위와 가운데 부위 모두 각각 고유한 단색으로 칠합니다. 회색은 쓰지 않습니다.'
      : '- 정확히 옆모습이고 오른쪽을 봅니다. 가만히 서 있는 기본 자세입니다. 각 다리가 옆에서 포개지지 않게 벌리고 꼬리와 날개는 몸통을 가리지 않게 펴서 끝까지 보여 줍니다.\n- 가까운 쪽의 부위마다 다른 단색 하나를 씁니다. 먼 쪽 다리와 날개는 가까운 쪽과 떨어져 보이면 회색 #808080으로 그려도 됩니다. 앱은 가까운 쪽을 읽고 좌우 짝을 만듭니다.')
    .replace('{{sideIds}}', front
      ? '- 부위 id와 이름의 좌우는 캐릭터 기준입니다. 정면에서 화면 오른쪽은 캐릭터의 왼쪽(`left`), 화면 왼쪽은 캐릭터의 오른쪽(`right`)입니다. 예: `arm_left_up`, `arm_right_up`, `arm_left_low`, `arm_right_low`. 한 쌍의 나머지 id는 같아야 합니다. 몸통과 머리는 방향 토큰을 쓰지 않습니다. 한쪽에만 있는 부위는 id에 `left`나 `right`를 쓰지 않습니다(예: 한 손에만 든 가방은 `bag`). 양쪽에 있는 모든 좌우 마디를 적습니다.'
      : '- 좌우 짝은 id에 `near`를 넣습니다(예: `leg_near_1_up`). 똑같이 한가운데 있는 부위에는 넣지 않습니다. 먼 쪽의 회색 부위는 적지 않습니다.')
  const out = join(resolve(workDir), 'out')
  await mkdir(out, { recursive: true })
  const { count } = task
  const files = Array.from({ length: count }, (_, i) => `   - 후보 ${i + 1}: 단색 그림 "${join(out, `candidate-${i + 1}.png`)}", 등고선 그림 "${join(out, volumeName(i + 1))}", 구조 글 "${join(out, `candidate-${i + 1}.json`)}"`)
  return [
    '## 이번 요청',
    `- 이름: ${meta.label}`,
    `- 몸: ${meta.request}`,
    ...(task.reason ? [`- 다시 요청한 이유: ${task.reason}`] : []),
    `- 서로 다른 안 ${count}장(안마다 단색 부위 그림과 같은 자리의 등고선 그림 한 벌)`,
    drawingLimit(count * 2),
    `- 부위 색(앞에서부터 차례로 씁니다): ${sketchColours(LISTED_COLOURS).join(' ')}`,
    '',
    '## 순서',
    `1. 내장 이미지 생성 도구 image_gen으로 아래 「그림 규칙」에 맞는 단색 부위 그림 ${count}장을 그립니다.`,
    '2. 도구가 돌려준 PNG 경로를 확인합니다. 생성 원본은 보통 CODEX_HOME 아래 generated_images에 있습니다.',
    '3. 파일 보기 도구로 그림을 열어 요청한 시점과 자세, 흰 배경, 부위 색을 확인하고, 원본 크기 그대로 셸에서 아래 단색 그림 경로로 복사합니다.',
    '4. 단색 그림마다 그 그림을 image_gen의 입력 그림으로 넣어 편집하는 방식으로 등고선 그림을 그립니다. 아래 「등고선 그림」 규칙을 따릅니다. 코드로 선을 긋거나 칠해서 만들지 않습니다. 편집이 안 되면 이유를 남기고 추가로 생성하지 않습니다.',
    '5. 등고선 그림도 원본 크기 그대로 아래 등고선 그림 경로로 복사합니다. 단색 그림과 크기가 달라도 크기를 바꾸지 않습니다.',
    '6. 단색 그림마다 그 그림을 보고 「구조 글」을 같은 번호의 JSON으로 씁니다. 좌표는 단색 그림의 픽셀입니다.',
    ...files,
    '7. 끝나면 남긴 파일과 등고선 그림을 어떻게 그렸는지 알려 줍니다. 그리기나 저장이 막히면 어느 단계에서 왜 막혔는지 마지막 답에 남깁니다.',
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
/** The 등고선 그림 of candidate N (M31); optional, the app reads only the 단색 그림. */
export const volumeName = (index: number): string => `candidate-${index}-volume.png`

/** The 등고선 그림 bytes when the file is there and is a PNG; null otherwise (older runs have none). */
async function readVolume(file: string): Promise<Buffer | null> {
  if (!(await isFile(file))) return null
  const bytes = await readFile(file).catch(() => null)
  if (!bytes) return null
  try {
    pngSize(bytes)
    return bytes
  } catch {
    return null
  }
}

const dataUrl = (bytes: Buffer): string => `data:image/png;base64,${bytes.toString('base64')}`

function parseCandidateId(id: string): { runId: string; index: number } | null {
  const m = /^([0-9]{14}-[0-9a-f]{8})-([1-9][0-9]*)$/.exec(id)
  if (!m) return null
  return { runId: m[1], index: Number(m[2]) }
}

async function readStructure(file: string, view?: BodySketchViewAngle): Promise<{ structure: BodySketchStructure | null; raw: unknown; problem: string | null }> {
  if (!(await isFile(file))) return { structure: null, raw: null, problem: '구조 글이 없습니다' }
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return { structure: null, raw: null, problem: '구조 글이 JSON이 아닙니다' }
  }
  try {
    let structure = readBodySketchStructure(raw)
    if (view) {
      structure = { ...structure, view }
      raw = { ...(raw as Record<string, unknown>), view }
    }
    return { structure, raw, problem: null }
  } catch (error) {
    return { structure: null, raw, problem: error instanceof Error ? error.message : String(error) }
  }
}

function readParts(bytes: Uint8Array, raw: unknown, notes: string[]): BodySketchRead {
  const { input, fallback, choices } = sketchToBody(bytes, raw)
  const { width, height, parts, skeleton } = input
  const document = buildBodyPlan(input, { label: '그림 후보', parts: choices }, null, 'body')
  const plan = readBodyPlan(document, '그림 후보')
  // Each paired limb is mirrored by the plan. Count the written near side just once.
  const legPairs = Object.values(plan.chains).filter(([id]) => plan.parts.some((p) => p.id === id && p.side === 'l'
    && (!input.front || /leg|thigh|shin|calf|foot|paw|다리|허벅지|정강이|발/i.test(`${p.id} ${p.label}`)))).length
  const mask = blankImage(width, height)
  const colours = sketchColours(parts.length + 2).slice(2).map((colour) => [...parseHex(colour), 192])
  parts.forEach((part, i) => {
    for (const { x, y } of part.cells) mask.data.set(colours[i], (y * width + x) * 4)
  })
  return {
    width, height, mask: dataUrl(encodePng(mask)), legPairs, notes,
    bones: skeleton.bones.map(({ id, pivot }) => ({ a: pivot, b: skeleton.tips[id] })),
    fallback: parts.filter((part) => fallback.includes(part.id)).map((part) => part.label)
  }
}

/** The candidates of the sketch's done runs (`runs` newest first). A broken file spoils only its own candidate. */
export async function readSketchCandidates(root: string, sketchId: string, runs: RunView<BodySketchRunTarget>[]): Promise<BodySketchCandidate[]> {
  assertSketchId(sketchId)
  const list: BodySketchCandidate[] = []
  const view = (await readBodySketch(root, sketchId))?.view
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
      const { structure, raw, problem } = await readStructure(join(out, `candidate-${index}.json`), view)
      const volume = pngProblem ? null : await readVolume(join(out, volumeName(index)))
      let read: BodySketchRead | null = null
      let readProblem = pngProblem ?? problem
      if (bytes && !readProblem && structure) {
        try {
          read = readParts(bytes, raw, structure.notes ?? [])
        } catch (error) {
          readProblem = error instanceof Error ? error.message : String(error)
        }
      }
      list.push({
        id: candidateId(run.runId, index), sketchId, runId: run.runId, runNumber: run.number, index,
        png: bytes && !pngProblem ? dataUrl(bytes) : '', volume: volume ? dataUrl(volume) : null, ...size,
        structure: pngProblem ? null : structure, read, problem: readProblem, reason: run.task.reason ?? null
      })
    }
  }
  return list
}

/** One candidate's files for S1's `startBodyPlanFromSketch`: the PNG bytes, the structure as written, the 등고선 그림. */
export async function readBodySketchCandidate(root: string, sketchId: string, id: string): Promise<{ png: Uint8Array; structure: unknown; volume: Uint8Array | null }> {
  assertSketchId(sketchId)
  const parsed = parseCandidateId(id)
  if (!parsed) throw new Error('후보 id가 올바르지 않습니다')
  const out = sketchOutDir(root, sketchId, parsed.runId)
  const png = join(out, `candidate-${parsed.index}.png`)
  if (!(await isFile(png))) throw new Error('후보 그림이 없습니다')
  const { raw, problem } = await readStructure(join(out, `candidate-${parsed.index}.json`), (await readBodySketch(root, sketchId))?.view)
  if (raw === null) throw new Error(`읽지 못함: ${problem}`)
  const volume = await readVolume(join(out, volumeName(parsed.index)))
  return { png: new Uint8Array(await readFile(png)), structure: raw, volume: volume ? new Uint8Array(volume) : null }
}
