import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { buildGuideCutInput, type GuideProblem, type PartGuides } from '../../shared/partGuides'
import { readJson, writeJsonAtomic } from '../fsx'
import { asArray, asBool, asInt, asRecord, asString } from '../../shared/json'
import type { RigFolderJson, RigFolderPart, RigPyMode, RigPyRequest } from '../methods/pixel/rigFolder'
import type { RigFolderFiles } from '../methods/pixel/rigFolderIo'
import { pythonToolsError } from '../pythonTools'

const runProcess = promisify(execFile)

export function rigFileName(name: string): string {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(name) || name.endsWith('.') || name.includes('..')) {
    throw new Error(`리그 파일에 쓸 수 없는 이름입니다: ${name}`)
  }
  return name
}

export async function writeRigInputs(folder: string, files: RigFolderFiles, guides?: PartGuides): Promise<void> {
  const input = buildGuideCutInput(guides, files.rig.slots.map(({ name }) => name))
  if (input) await writeJsonAtomic(join(folder, 'guides.json'), input)
  else await rm(join(folder, 'guides.json'), { force: true })
  await writeJsonAtomic(join(folder, 'rig.json'), files.rig)
  await Promise.all(Object.entries(files.parts).map(([name, part]) =>
    writeJsonAtomic(join(folder, 'parts', `${rigFileName(name)}.json`), part)))
}

export class GuideCutStopped extends Error {
  constructor(readonly problems: GuideProblem[]) {
    super('울타리 고치기')
  }
}

export function guideCells(raw: unknown): [number, number][] {
  return asArray(raw, '울타리 픽셀').map((item) => {
    const [x, y] = asArray(item, '울타리 픽셀 좌표')
    return [asInt(x, '울타리 픽셀 x'), asInt(y, '울타리 픽셀 y')]
  })
}

function readGuideProblems(raw: unknown): GuideProblem[] {
  return asArray(raw, '울타리로 자르기 결과').map((item) => {
    const { kind, group, cells } = asRecord(item, '울타리 문제')
    if (kind === 'no-owner') return { kind, group: '', cells: guideCells(cells) }
    if (kind === 'empty-group') return { kind, group: asString(group, '울타리 묶음'), cells: guideCells(cells) }
    throw new Error('모르는 울타리 문제입니다')
  })
}

export async function runRigPython(
  folder: string, mode: RigPyMode, sourceHash: string,
  options: { resourceRoot: string; pythonPath?: string; signal?: AbortSignal },
  args: RigPyRequest['args'] = {}
) {
  const dir = resolve(folder)
  const out = join(dir, 'out')
  const result = join(out, 'result.json')
  await mkdir(dir, { recursive: true })
  await rm(result, { force: true })
  await writeJsonAtomic(join(dir, 'in.json'), { mode, sourceHash, args } satisfies RigPyRequest)
  let failure: unknown
  try {
    await runProcess(options.pythonPath ?? 'python3', ['-B', join(options.resourceRoot, 'python', 'rig.py'), mode, dir], {
      cwd: dir, signal: options.signal
    })
  } catch (error) {
    options.signal?.throwIfAborted()
    failure = error
  }
  const raw = await readJson(result).catch((cause: unknown) => {
    throw pythonToolsError(failure) ?? new Error('리그 작업 결과를 읽을 수 없습니다. Python 설정과 실행 기록을 확인해 주세요.', { cause: failure ?? cause })
  })
  const report = asRecord(raw, '리그 작업 결과')
  if (report.sourceHash !== sourceHash) throw new Error('리그 작업 결과의 원본 해시가 다릅니다')
  if (!asBool(report.ok, '리그 작업 성공 여부')) {
    if (report.guide_problems !== undefined) throw new GuideCutStopped(readGuideProblems(report.guide_problems))
    // `detail` is the program's own exception text, kept for the run log; the message is said for a person.
    throw new Error(asString(report.error, '리그 작업 오류'), { cause: typeof report.detail === 'string' ? new Error(report.detail, { cause: failure }) : failure })
  }
  if (failure) throw new Error('리그 작업이 끝나지 않았습니다.', { cause: failure })
  const files = asArray(report.files, '리그 결과 파일').map((file) => asString(file, '리그 결과 경로'))
  const root = await realpath(out)
  async function path(name: string): Promise<string> {
    if (!files.includes(name) || name.split('/').some((part) => !part || part === '.' || part === '..' || /[\\:]/.test(part))) {
      throw new Error(`리그 결과에 지정한 파일이 없습니다: ${name}`)
    }
    const file = join(out, name)
    if (!(await lstat(file)).isFile() || !(await realpath(file)).startsWith(root + sep)) {
      throw new Error(`리그 결과 폴더 밖의 파일입니다: ${name}`)
    }
    return file
  }
  return {
    files,
    path,
    read: async (name: string) => readFile(await path(name)),
    json: async (name: string) => readJson(await path(name)),
    async rigFolder(): Promise<RigFolderFiles> {
      const rig = await readJson(await path('rig.json')) as RigFolderJson
      const entries = await Promise.all(files.filter((file) => /^parts\/[^/]+\.json$/.test(file)).map(async (file) =>
        [file.slice('parts/'.length, -'.json'.length), await readJson(await path(file)) as RigFolderPart] as const))
      return { rig, parts: Object.fromEntries(entries) }
    }
  }
}
