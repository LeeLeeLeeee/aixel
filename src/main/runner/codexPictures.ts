import { lstat, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { decodePng } from '../../core/png'

const threadId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

async function readablePng(file: string): Promise<Buffer | null> {
  try {
    const bytes = await readFile(file)
    const { data } = decodePng(bytes)
    return data.some((value, i) => i % 4 === 3 && value > 0) ? bytes : null
  } catch { return null }
}

/** A limit stop can interrupt Codex between image generation and the copy into out/. */
export class CodexPictures {
  thread?: string
  private readonly since = Date.now()
  private readonly home: string

  constructor(env: NodeJS.ProcessEnv) {
    this.home = env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
  }

  async recover(work: string, limit: number): Promise<string | undefined> {
    const until = Date.now()
    if (!this.thread || !threadId.test(this.thread) || !isAbsolute(this.home)) return
    const out = join(work, 'out')
    if (!(await lstat(out).catch(() => null))?.isDirectory()) return
    const root = join(this.home, 'generated_images')
    const dir = join(root, this.thread)
    for (const folder of [root, dir]) {
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return
    }
    let incomplete = false
    for (let i = 1; i <= limit; i++) {
      const file = join(out, `candidate-${i}.png`)
      const stat = await lstat(file).catch(() => null)
      if (!stat || !stat.isFile() || !(await readablePng(file))) {
        incomplete = true
        break
      }
    }
    if (!incomplete) return
    const files: { path: string; time: number }[] = []
    for (const name of await readdir(dir)) {
      if (!/\.png$/i.test(name)) continue
      const path = join(dir, name)
      const stat = await lstat(path).catch(() => null)
      if (stat?.isFile() && stat.mtimeMs >= this.since && Math.floor(stat.mtimeMs) <= until) files.push({ path, time: stat.mtimeMs })
    }
    const originals = join(out, 'originals')
    let saved = 0
    for (const { path } of files.sort((a, b) => a.time - b.time || a.path.localeCompare(b.path))) {
      const bytes = await readablePng(path)
      if (!bytes) continue
      if (limit === 1) {
        const first = join(out, 'candidate-1.png')
        if ((await lstat(first).catch(() => null))?.isFile()) await rename(first, first + '.partial')
        await writeFile(first, bytes, { flag: 'wx' })
        return
      }
      // Creation order does not identify a direction or part. Never invent a candidate number.
      if (!saved) await mkdir(originals)
      await writeFile(join(originals, `original-${++saved}.png`), bytes, { flag: 'wx' })
    }
    if (saved) return '원본은 실행 기록에 보존됨'
  }
}
