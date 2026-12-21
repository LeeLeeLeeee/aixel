import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { CodexPictures } from '../../src/main/runner/codexPictures'

it('생성 상한으로 멈춘 실행의 계정·대화·시각이 맞고 판독 가능한 PNG만 회수한다', async () => {
  const work = await mkdtemp(join(tmpdir(), 'codex-pictures-'))
  try {
    const thread = '12345678-1234-1234-1234-123456789012'
    const home = join(work, 'account')
    const dir = join(home, 'generated_images', thread)
    const otherThread = join(home, 'generated_images', thread.replace(/^1/, '2'))
    const otherAccount = join(work, '.codex', 'generated_images', thread)
    const out = join(work, 'out')
    for (const folder of [dir, otherThread, otherAccount, out]) await mkdir(folder, { recursive: true })
    const run = new CodexPictures({ CODEX_HOME: home, HOME: work })
    const image = blankImage(1, 1)
    await writeFile(join(dir, 'empty.png'), encodePng(image))
    setPixel(image, 0, 0, '#abcdef')
    const png = encodePng(image)
    await writeFile(join(dir, 'broken.png'), png.subarray(0, 18))
    await writeFile(join(otherAccount, 'other.png'), png)
    await writeFile(join(otherThread, 'other.png'), png)
    await symlink(join(otherThread, 'other.png'), join(dir, 'linked.png'))
    for (const delta of [-60_000, 60_000]) {
      const file = join(dir, `${delta}.png`)
      await writeFile(file, png)
      const at = new Date(Date.now() + delta)
      await utimes(file, at, at)
    }
    run.thread = thread
    await run.recover(work, 1)
    expect(await readdir(out)).toEqual([])
    await writeFile(join(dir, 'current.png'), png)
    run.thread = '../' + thread
    await run.recover(work, 1)
    expect(await readdir(out)).toEqual([])
    run.thread = thread
    await run.recover(work, 1)
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(png)
    await writeFile(join(out, 'candidate-1.png'), png.subarray(0, 20))
    await run.recover(work, 1)
    expect(await readFile(join(out, 'candidate-1.png.partial'))).toEqual(png.subarray(0, 20))
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(png)
    setPixel(image, 0, 0, '#000000')
    const existing = encodePng(image)
    await writeFile(join(out, 'candidate-1.png'), existing)
    await run.recover(work, 1)
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(existing)
  } finally { await rm(work, { recursive: true, force: true }) }
})
