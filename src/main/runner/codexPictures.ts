import { lstat, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { completePictures, PictureRecoveryError, readablePng, saveOriginal, saveUnused } from './pictureFiles'

const threadId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** A limit stop can interrupt Codex between image generation and the copy into out/. */
export class CodexPictures {
  thread?: string
  private readonly since = Date.now()
  private readonly home: string

  constructor(env: NodeJS.ProcessEnv) {
    this.home = env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
  }

  async recover(work: string, limit: number): Promise<{ notice: string; originals: string[] } | undefined> {
    const until = Date.now()
    if (!this.thread || !threadId.test(this.thread) || !isAbsolute(this.home)) return
    const out = join(work, 'out')
    if (!(await lstat(out).catch(() => null))?.isDirectory()) return
    const root = join(this.home, 'generated_images')
    const dir = join(root, this.thread)
    for (const folder of [root, dir]) {
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) return
    }
    const files: { path: string; time: number }[] = []
    for (const name of await readdir(dir)) {
      if (!/\.png$/i.test(name)) continue
      const path = join(dir, name)
      const stat = await lstat(path).catch(() => null)
      if (stat?.isFile() && stat.mtimeMs >= this.since && Math.floor(stat.mtimeMs) <= until) files.push({ path, time: stat.mtimeMs })
    }
    const originals: string[] = []
    let single: Buffer | undefined
    for (const { path } of files.sort((a, b) => a.time - b.time || a.path.localeCompare(b.path))) {
      const png = await readablePng(path)
      if (!png) continue
      originals.push(await saveOriginal(out, png.bytes))
      if (limit === 1 && png.visible) single = png.bytes
    }
    if (!originals.length) return
    if (originals.length > limit) {
      if (await completePictures(out, limit)) return { notice: `원본 ${originals.length}장 보존`, originals }
      throw new PictureRecoveryError(originals, `요청한 ${limit}장보다 원본이 많아 결과를 정할 수 없습니다.`)
    }
    // Creation order cannot assign a direction or part. Only a single visible original has a definite slot.
    if (limit !== 1) return { notice: '원본은 실행 기록에 보존됨', originals }
    if (!single) throw new PictureRecoveryError(originals, '그림이 모두 투명해 후보로 쓸 수 없습니다.')
    const first = join(out, 'candidate-1.png')
    const stat = await lstat(first).catch(() => null)
    if (stat) {
      if (!stat.isFile()) throw new PictureRecoveryError(originals, '기존 후보 자리에 파일을 저장할 수 없습니다.')
      if ((await readablePng(first))?.visible) return
      await saveUnused(await readFile(first), n => first + (n === 1 ? '.partial' : `.partial-${n}`))
      await unlink(first)
    }
    await writeFile(first, single, { flag: 'wx' })
  }
}
