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
    await writeFile(join(out, 'candidate-1.png.partial'), 'earlier')
    await writeFile(join(out, 'candidate-1.png'), png.subarray(0, 20))
    await run.recover(work, 1)
    expect(await readFile(join(out, 'candidate-1.png.partial'), 'utf8')).toBe('earlier')
    expect(await readFile(join(out, 'candidate-1.png.partial-2'))).toEqual(png.subarray(0, 20))
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(png)
    setPixel(image, 0, 0, '#000000')
    const existing = encodePng(image)
    await writeFile(join(out, 'candidate-1.png'), existing)
    await run.recover(work, 1)
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(existing)
  } finally { await rm(work, { recursive: true, force: true }) }
})

it.each(['absent', 'transparent', 'complete'])('두 원본을 모두 보존하고 도구가 저장한 보이는 후보만 인정한다 (기존 후보 %s)', async existing => {
  const work = await mkdtemp(join(tmpdir(), 'codex-pictures-'))
  try {
    const run = new CodexPictures({ CODEX_HOME: work })
    run.thread = '12345678-1234-1234-1234-123456789012'
    const dir = join(work, 'generated_images', run.thread)
    const out = join(work, 'out')
    const originals = join(out, 'originals')
    await mkdir(dir, { recursive: true })
    await mkdir(originals, { recursive: true })
    await writeFile(join(originals, 'original-1.png'), 'earlier')
    const image = blankImage(1, 1)
    setPixel(image, 0, 0, '#abcdef')
    const first = encodePng(image)
    const saved = existing === 'complete' ? first : encodePng(blankImage(1, 1))
    if (existing !== 'absent') await writeFile(join(out, 'candidate-1.png'), saved)
    await writeFile(join(dir, 'a.png'), first)
    setPixel(image, 0, 0, '#112233')
    const second = encodePng(image)
    await writeFile(join(dir, 'b.png'), second)
    if (existing === 'complete') expect((await run.recover(work, 1))?.notice).toBe('원본 2장 보존')
    else await expect(run.recover(work, 1)).rejects.toThrow(/원본 2장.*다시 요청.*직접/)
    expect(await readFile(join(originals, 'original-1.png'), 'utf8')).toBe('earlier')
    expect(await readFile(join(originals, 'original-2.png'))).toEqual(first)
    expect(await readFile(join(originals, 'original-3.png'))).toEqual(second)
    if (existing !== 'absent') expect(await readFile(join(out, 'candidate-1.png'))).toEqual(saved)
    else expect(await readdir(out)).toEqual(['originals'])
  } finally { await rm(work, { recursive: true, force: true }) }
})

it('전부 투명한 PNG는 원본에만 남긴다', async () => {
  const work = await mkdtemp(join(tmpdir(), 'codex-pictures-'))
  try {
    const run = new CodexPictures({ CODEX_HOME: work })
    run.thread = '12345678-1234-1234-1234-123456789012'
    const dir = join(work, 'generated_images', run.thread)
    await mkdir(dir, { recursive: true })
    await mkdir(join(work, 'out'))
    const bytes = encodePng(blankImage(1, 1))
    await writeFile(join(dir, 'transparent.png'), bytes)
    await expect(run.recover(work, 1)).rejects.toThrow(/투명.*원본 1장/)
    expect(await readdir(join(work, 'out'))).toEqual(['originals'])
    expect(await readFile(join(work, 'out/originals/original-1.png'))).toEqual(bytes)
  } finally { await rm(work, { recursive: true, force: true }) }
})

it('저장하지 않고 끝난 시안은 보이는 원본을 그린 순서대로 메모와 함께 후보로 되살린다', async () => {
  const work = await mkdtemp(join(tmpdir(), 'codex-pictures-'))
  try {
    const run = new CodexPictures({ CODEX_HOME: work })
    const out = join(work, 'out')
    await mkdir(out)
    expect(await run.restoreDesigns(work, 3, '메모')).toBe(0)
    run.thread = '12345678-1234-1234-1234-123456789012'
    const dir = join(work, 'generated_images', run.thread)
    await mkdir(dir, { recursive: true })
    expect(await run.restoreDesigns(work, 3, '메모')).toBe(0)
    expect(await readdir(out)).toEqual([])
    const image = blankImage(1, 1)
    await writeFile(join(dir, 'a.png'), encodePng(image))
    const pictures = ['#abcdef', '#112233'].map((color) => {
      setPixel(image, 0, 0, color)
      return encodePng(image)
    })
    await writeFile(join(dir, 'b.png'), pictures[0])
    await writeFile(join(dir, 'c.png'), pictures[1])
    expect(await run.restoreDesigns(work, 3, '메모')).toBe(2)
    expect((await readdir(out)).sort()).toEqual(['candidate-1.note.txt', 'candidate-1.png', 'candidate-2.note.txt', 'candidate-2.png', 'originals'])
    expect(await readFile(join(out, 'candidate-1.png'))).toEqual(pictures[0])
    expect(await readFile(join(out, 'candidate-2.png'))).toEqual(pictures[1])
    expect(await readFile(join(out, 'candidate-2.note.txt'), 'utf8')).toBe('메모\n')
    expect(await readdir(join(out, 'originals'))).toHaveLength(3)
    // A picture the AI saved itself stays (one of a tileset's two materials): which number the others belong to is unknown.
    await rm(join(out, 'candidate-1.png'))
    expect(await run.restoreDesigns(work, 3, '메모')).toBe(0)
    expect(await readdir(out)).not.toContain('candidate-1.png')
  } finally { await rm(work, { recursive: true, force: true }) }
})
