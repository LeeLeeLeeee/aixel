import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { decodePng } from '../../core/png'

export async function readablePng(file: string): Promise<{ bytes: Buffer; visible: boolean } | null> {
  try {
    if (!(await lstat(file)).isFile()) return null
    const bytes = await readFile(file)
    const { data } = decodePng(bytes)
    return { bytes, visible: data.some((value, i) => i % 4 === 3 && value > 0) }
  } catch { return null }
}

export async function completePictures(out: string, count: number): Promise<boolean> {
  for (let i = 1; i <= count; i++) {
    if (!(await readablePng(join(out, `candidate-${i}.png`)))?.visible) return false
  }
  return true
}

export class PictureRecoveryError extends Error {
  constructor(readonly originals: string[], reason: string) {
    super(`${reason} 원본 ${originals.length}장을 보존했습니다. 다시 요청하거나 직접 골라 주세요.`)
  }
}

/** The run may already contain files left by the person or the tool. Never replace one. */
export async function saveUnused(bytes: Buffer, name: (n: number) => string): Promise<string> {
  for (let n = 1; ; n++) {
    const path = name(n)
    try {
      await writeFile(path, bytes, { flag: 'wx' })
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export async function saveOriginal(out: string, bytes: Buffer): Promise<string> {
  const folder = join(out, 'originals')
  await mkdir(folder, { recursive: true })
  if (!(await lstat(folder)).isDirectory()) throw new Error('그림 원본을 보관할 폴더가 아닙니다.')
  return saveUnused(bytes, n => join(folder, `original-${n}.png`))
}
