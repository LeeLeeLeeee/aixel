import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { parseAseprite } from '../../src/core/methods/pixel/aseprite'
import { migrateRegistered } from '../../src/core/migrate'
import { MigrationDeferred } from '../../src/core/migrateShared'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../../src/core/png'
import { tempDir, tempLibrary } from './helpers'

/**
 * M22 R7 pin: what `aixel migrate` leaves behind for one registered character, recorded from the code before the
 * shared migration helpers moved: every library file (JSON read back with ids and times masked, pictures by hash), the
 * game's lock file, and the deferral when a game frame differs from the hand edit.
 */
const fixture = (name: string) => join(__dirname, '..', 'fixtures', 'aseprite', name)
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g

function sheet(frames: Rgba[]): Buffer {
  const out = blankImage(frames[0].width * frames.length, frames[0].height)
  frames.forEach((frame, i) => paste(out, frame, i * frame.width, 0))
  return encodePng(out)
}

/** A game copy with `hero`: the base picture and a two-frame `walk` whose last hand edit is `linked.aseprite`. */
async function gameCopy(walkPng?: (frames: Rgba[]) => void) {
  const game = await tempDir()
  const dir = join(game, 'assets', 'characters', 'hero')
  await mkdir(join(dir, 'references'), { recursive: true })
  await mkdir(join(game, 'art', 'make', 'hero'), { recursive: true })
  await writeFile(join(game, 'project.godot'), '')
  const aseprite = await readFile(fixture('linked.aseprite'))
  const durations = parseAseprite(aseprite).document.frames.map((f) => f.durationMs)
  const frames = [decodePng(await readFile(fixture('linked-1.png'))), decodePng(await readFile(fixture('linked-2.png')))]
  await writeFile(join(dir, '기준그림.png'), encodePng(frames[0]))
  walkPng?.(frames)
  await writeFile(join(dir, 'walk.png'), sheet(frames))
  await writeFile(join(dir, 'walk.aseprite'), aseprite)
  await writeFile(join(dir, 'references', 'walk.png'), await readFile(fixture('linked-2.png')))
  await writeJsonAtomic(join(dir, 'asset.json'), {
    version: 1, kind: 'character', displayName: '나그네', role: 'enemy',
    directions: { set: 'top-down', base: 'e', drawn: ['e'], flip: { w: 'e' } },
    motions: {
      기준그림: { frameWidth: 3, frameHeight: 2, frameCount: 1 },
      walk: { frameWidth: 3, frameHeight: 2, frameCount: 2, durations, loop: true, keyPoses: { file: 'references/walk.png', columns: 2, frames: [1, 2] } }
    }
  })
  await writeJsonAtomic(join(dir, '06-parts', 'rig.json'), { body: 'biped', slots: [{ name: 'hand_near', part: 'sword_blade' }, { name: 'torso', part: 'torso' }] })
  await writeJsonAtomic(join(game, 'art', 'make', 'hero', 'registered.json'), { version: 1, asset: 'hero', dir: 'assets/characters/hero', files: {} })
  return { game, dir }
}

/** Every file under `root`: JSON with the roots, ids and times masked; anything else by its hash. */
async function tree(root: string, roots: string[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  const walk = async (dir: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) { await walk(path); continue }
      const bytes = await readFile(path)
      const name = relative(root, path).replace(UUID, '<id>')
      if (!/\.json$/.test(entry.name)) { out[name] = sha256(bytes).slice(0, 16); continue }
      const text = roots.reduce((t, r, i) => t.split(r).join(`<root${i}>`), bytes.toString('utf8'))
      out[name] = JSON.parse(text.replace(UUID, '<id>').replace(TIME, '<time>'))
    }
  }
  await walk(root)
  return out
}

describe('M22 R7 이전 결과 기록', () => {
  it('등록된 캐릭터 하나를 옮긴 라이브러리 파일과 게임의 잠금 파일', async () => {
    const lib = await tempLibrary('heroes')
    const { game, dir } = await gameCopy()
    const result = await migrateRegistered(lib, game, 'hero', { gameId: 'heroes' })
    const roots = [lib.root, game]
    expect(JSON.parse(JSON.stringify(result).split(lib.root).join('<root0>').split(game).join('<root1>').replace(UUID, '<id>').replace(TIME, '<time>'))).toMatchSnapshot('result')
    expect(await tree(lib.root, roots)).toMatchSnapshot('library')
    expect(await tree(dir, roots)).toMatchSnapshot('game character folder')
    expect(await tree(join(game, 'art', 'make', 'hero'), roots)).toMatchSnapshot('game make folder with the lock file')
  })

  it('게임 컷이 손질본과 한 칸 다르면 아무것도 쓰지 않고 보류합니다', async () => {
    const lib = await tempLibrary('heroes')
    const { game } = await gameCopy((frames) => { frames[1].data[3] = frames[1].data[3] === 0 ? 255 : 0 })
    const error = await migrateRegistered(lib, game, 'hero', { gameId: 'heroes' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect(error instanceof MigrationDeferred ? { ...error, message: error.message } : null).toMatchSnapshot('deferred')
    expect(await tree(lib.root, [lib.root, game])).toMatchSnapshot('library untouched')
  })
})
