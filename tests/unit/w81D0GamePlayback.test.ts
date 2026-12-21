import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { decodePng, pixelAt } from '../../src/core/png'
import { tempDir } from './helpers'
import { gwFile, requirePrereqsWhen } from '../testPrereqs'

// Generate the input bundles with w81D0ValueTouch.test.ts under the same W81_D0_BUNDLE_FIXTURE.
const fixture = process.env.W81_D0_BUNDLE_FIXTURE
// Run by hand: game-workbench is needed (and checked before the run) only when W81_D0_RENDER_GODOT turns it on.
const { gw } = requirePrereqsWhen('W81_D0_RENDER_GODOT', 'gw')
const importer = gwFile(gw ?? '', 'app/src/main/assets/aixelImport.ts')
const identity = gwFile(gw ?? '', 'app/src/main/assets/aixelIdentity.ts')
const godot = process.env.GODOT_BIN ?? '/Applications/Godot_mono.app/Contents/MacOS/Godot'
const run = promisify(execFile)

interface DrawnFrame {
  positions: Record<string, [number, number]>
  pixel: string
  under: string
}

interface BakedLayer {
  id: string
  png: string
  durations: number[]
  anchor: { x: number; y: number }
  cellWidth: number
  cellHeight: number
  columns: number
}

it.skipIf(!process.env.W81_D0_RENDER_GODOT)(
  'imports real value-touch sends and plays projectile loops and overlapping pixels in Godot', async () => {
    if (!fixture || !existsSync(godot) || !existsSync(importer)) {
      throw new Error('Set W81_D0_BUNDLE_FIXTURE and GODOT_BIN, and AIXEL_GW_ROOT to the game-workbench checkout')
    }
    const { importAixelBundle } = await import(/* @vite-ignore */ importer) as {
      importAixelBundle: (folder: string, game: string) => { status: string }
    }
    const { aixelEffectName } = await import(/* @vite-ignore */ identity) as { aixelEffectName: (id: string) => string }
    const root = await tempDir()
    const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T
    const library = join(root, 'library')
    await mkdir(join(library, 'exports'), { recursive: true })
    const install = async (game: string, relative: string) => {
      const source = join(fixture, relative)
      const info = await readJson<{ assetId: string; libraryId: string }>(join(source, 'export.json'))
      // Each test asset may have come from its own temporary library.
      await writeFile(join(library, 'library.json'), JSON.stringify({ schemaVersion: 1, libraryId: info.libraryId, name: 'D0' }))
      const folder = join(library, 'exports', info.assetId)
      await cp(source, folder, { recursive: true })
      expect(await importAixelBundle(folder, game)).toMatchObject({ status: 'installed' })
      return aixelEffectName(info.assetId)
    }
    const prepareGame = async (name: string) => {
      const game = join(root, name)
      await mkdir(game)
      await writeFile(join(game, 'project.godot'), '[rendering]\nrenderer/rendering_method="gl_compatibility"\n')
      await cp(gwFile(gw ?? '', 'godot/addons/workbench_play'), join(game, 'addons/workbench_play'), { recursive: true })
      await cp(resolve('tests/fixtures/w81-value-touch-play.gd'), join(game, 'play.gd'))
      return game
    }
    const original = await prepareGame('original')
    const touched = await prepareGame('touched')
    const originalProjectile = await install(original, 'projectile/original')
    const touchedProjectile = await install(touched, 'projectile/touched')
    const particles = await install(original, 'particles/original')
    expect(await install(touched, 'particles/touched')).toBe(particles)
    const overlay = await install(touched, 'v2')

    // Compare at sample times present in both bakes, aligning their different atlas anchors.
    const particleFrames = async (game: string) => {
      const dir = join(game, 'assets/effects', particles)
      const { sourceHash } = await readJson<{ sourceHash: string }>(join(dir, 'baked/latest.json'))
      const { layers } = await readJson<{ layers: BakedLayer[] }>(join(dir, 'baked', sourceHash, 'manifest.json'))
      return Promise.all(layers.map(async ({ id, png, durations, anchor, cellWidth, cellHeight, columns }) => {
        const atlas = decodePng(await readFile(join(dir, png)))
        const times = durations.map((_, i) => durations.slice(0, i).reduce((total, ms) => total + ms, 0))
        return [id, [80, 160].map(time => {
          const frame = times.indexOf(time)
          expect(frame).toBeGreaterThanOrEqual(0)
          const pixels: Record<string, string> = {}
          for (let y = 0; y < cellHeight; y++) {
            for (let x = 0; x < cellWidth; x++) {
              const color = pixelAt(atlas, frame % columns * cellWidth + x, Math.floor(frame / columns) * cellHeight + y)
              if (color) pixels[`${x - anchor.x},${y - anchor.y}`] = color
            }
          }
          expect(Object.keys(pixels).length).toBeGreaterThan(0)
          return pixels
        })]
      }))
    }
    expect(await particleFrames(touched)).toEqual(await particleFrames(original))

    const play = async (game: string, effect: string, withOverlay = false) => {
      const runs = [{ effect, projectile: true, times: [0, 199, 200, 320, 800, 1000, 1999, 2000] }]
      if (withOverlay) runs.push({ effect: overlay, projectile: false, times: [110] })
      const input = join(game, 'cases.json')
      await writeFile(input, JSON.stringify({ runs }))
      const options = { timeout: 25_000, env: { ...process.env, XDG_DATA_HOME: game } }
      await run(godot, ['--headless', '--path', game, '--import'], options)
      const { stdout, stderr } = await run(godot, ['--path', game, '--position', '-1000,-1000', '--resolution', '128x128',
        '--script', 'res://play.gd', '--', input], options)
      expect(stderr).not.toMatch(/(?:SCRIPT )?ERROR/)
      const result = stdout.split('\n').find(line => line.startsWith('{"runs":'))
      expect(result, stdout + stderr).toBeDefined()
      return (JSON.parse(result!) as { runs: DrawnFrame[][] }).runs
    }
    const [before] = await play(original, originalProjectile)
    const [after, overlap] = await play(touched, touchedProjectile, true)
    expect(after.map(({ positions }) => positions)).toEqual(before.map(({ positions }) => positions))
    expect(after.slice(0, -1).map(({ positions }) => positions)).toEqual(Array.from({ length: 7 }, () => ({
      orb: [100, 110], streak: [100, 100]
    })))
    expect(after.at(-1)?.positions).toEqual({})
    expect(after.map(({ pixel }) => pixel)).toEqual(['ff00ffff', 'ffffffff', 'ff00ffff', 'ffffffff', 'ff00ffff', 'ff00ffff', 'ffffffff', '00000000'])
    expect(overlap[0]).toMatchObject({ pixel: 'ffffffff', under: '000000ff' })
  }, 90_000
)
