import { spawnSync } from 'node:child_process'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { importMotion } from '../../src/core/stages/motionImport'
import { openMotion } from '../../src/core/stages/motions'
import { gwFile, requirePrereqs } from '../testPrereqs'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const { gw } = requirePrereqs('gw')

async function character() {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험 캐릭터', palette: [DARK, RED] })
  const target = { root: lib.root, assetId }
  await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
  return { lib, target }
}

const bytes = (data: Uint8Array) => new Uint8Array(data).buffer
const color = (i: number) => `#${(i * 31).toString(16).padStart(2, '0')}3456`

function cut(i: number, width = 6) {
  const picture = blankImage(width, 4)
  setPixel(picture, 1, 2, color(i))
  setPixel(picture, 2, 2, DARK)
  setPixel(picture, 3, 2, RED)
  picture.data[(2 * width + 2) * 4 + 3] = 64
  picture.data[(2 * width + 3) * 4 + 3] = 160
  return { name: `move-0${i}.png`, bytes: bytes(encodePng(picture)) }
}

it.skipIf(!gw)('여덟 PNG의 순서·재생 시간·기준점을 aixel과 게임 설치에서 보존한다', async () => {
  const { lib, target } = await character()
  const order = [2, 3, 4, 5, 6, 7, 8, 1]
  const durations = order.map(i => 80 + i * 10)
  const manifest = {
    anchor: { x: 2, y: 3 }, loop: false, directions: [{
      id: 'single', frames: order.toSorted((a, b) => a - b).map(i => ({ file: cut(i).name, durationMs: 80 + i * 10 }))
    }]
  }
  const files = [...order.map(i => cut(i)), { name: 'set.json', bytes: bytes(Buffer.from(JSON.stringify(manifest))) }]
  const stageId = await importMotion(target, { files, reordered: true, smooth: false })
  const view = await openMotion({ ...target, stageId })
  expect(view.version).toBe(1)
  expect(view.frames.map(row => row.durationMs)).toEqual(durations)
  expect(view.request.loop).toBe(false)
  const { dir } = await writeExportBundle(lib, target.assetId)
  const layout = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')).motions.move
  expect(layout).toMatchObject({ frameWidth: 8, frameHeight: 4, frameCount: 8, durations, loop: false, directionGroundY: 3 })
  const sheet = decodePng(await readFile(join(dir, 'move.png')))
  for (const [index, i] of order.entries()) {
    const aixel = decodePng(Buffer.from(view.frames[index].preview.split(',')[1], 'base64'))
    expect(pixelAt(aixel, 3, 2)).toBe(color(i))
    expect(pixelAt(sheet, index * 8 + 3, 2)).toBe(color(i))
    expect(pixelAt(sheet, index * 8 + 4, 2)).toBeNull()
    expect(pixelAt(sheet, index * 8 + 5, 2)).toBe(RED)
  }
  expect(sheet.data.filter((_, i) => i % 4 === 3).every(alpha => alpha === 0 || alpha === 255)).toBe(true)

  const game = await tempDir()
  await writeFile(join(game, 'project.godot'), '[application]\nconfig/name="J5"\n')
  const importer = gwFile(gw!, 'app/src/main/assets/aixelImport.ts')
  const { importAixelBundle } = await import(/* @vite-ignore */ importer) as {
    importAixelBundle: (bundle: string, game: string) => Promise<{ status: string; dir: string }>
  }
  const installed = await importAixelBundle(dir, game)
  expect(installed.status).toBe('installed')
  const folder = join(game, installed.dir)
  expect(JSON.parse(await readFile(join(folder, 'asset.json'), 'utf8')).motions.move).toMatchObject(layout)
  expect(await readFile(join(folder, 'move.png'))).toEqual(await readFile(join(dir, 'move.png')))
  const godot = process.env.AIXEL_J5_GODOT
  if (godot) {
    for (const file of ['character_motion.gd', 'directions.gd']) {
      await copyFile(join(gwFile(gw!, 'godot/addons/workbench_play'), file), join(game, file))
    }
    await writeFile(join(game, 'workbench-character-motions.json'), JSON.stringify({ version: 1, names: { move: 'move' } }))
    await writeFile(join(game, 'play.gd'), `extends SceneTree

func _initialize() -> void:
	var folder := OS.get_cmdline_user_args()[0]
	var sprite := Sprite2D.new()
	root.add_child(sprite)
	sprite.centered = false
	sprite.texture = ImageTexture.create_from_image(Image.load_from_file(folder.path_join("기준그림.png")))
	sprite.offset = Vector2(-floori(sprite.get_rect().size.x / 2), -3)
	var motion = preload("res://character_motion.gd").new()
	root.add_child(motion)
	motion.setup(sprite, folder.path_join("asset.json"), {"side": true, "walks": true})
	motion.report_state("move", Vector2.RIGHT)
	motion._show_travel(0.0)
	var image := Image.load_from_file(folder.path_join("move.png"))
	var strips := Image.create_empty(8 * 8, 4, false, Image.FORMAT_RGBA8)
	var hex := [${order.map(i => `"${color(i).slice(1)}"`).join(', ')}]
	var durations := [${durations.join(', ')}]
	for i in range(hex.size()):
		if sprite.get_meta("workbench_cut", -1) != i or sprite.offset != Vector2(-4, -3):
			quit(1)
			return
		if image.get_pixel(int(sprite.region_rect.position.x) + 3, 2).to_html(false) != hex[i]:
			quit(2)
			return
		strips.blit_rect(image, Rect2i(sprite.region_rect), Vector2i(i * 8, 0))
		motion._show_travel(durations[i] - 1)
		if sprite.get_meta("workbench_cut", -1) != i:
			quit(3)
			return
		motion._show_travel(1)
	if sprite.get_meta("workbench_cut", -1) != 7:
		quit(4)
		return
	var args := OS.get_cmdline_user_args()
	if args.size() > 1:
		strips.resize(8 * 8 * 8, 4 * 8, Image.INTERPOLATE_NEAREST)
		if strips.save_png(args[1]) != OK:
			quit(5)
			return
	print("J5: 8 cuts, durations and origin match")
	quit()
`)
    const capture = process.env.AIXEL_J5_GAME_SHOT
    const result = spawnSync(godot, [
      '--headless', '--path', game, '--script', 'res://play.gd', '--', folder, ...(capture ? [capture] : [])
    ], { timeout: 10_000, encoding: 'utf8' })
    expect(result.status, `${result.error ?? ''}
${result.stdout}
${result.stderr}`).toBe(0)
    expect(result.stderr).not.toContain('SCRIPT ERROR')
    expect(result.stdout).toContain('J5: 8 cuts, durations and origin match')
  }
})

it('PNG 누락·캔버스 불일치·읽을 수 없는 파일을 동작을 만들기 전에 잡는다', async () => {
  const { lib, target } = await character()
  for (const [files, message] of [
    [[cut(1), cut(3)], '빠진 컷'],
    [[cut(1), cut(2, 5)], '캔버스 크기'],
    [[cut(1), { name: 'move-02.png', bytes: bytes(Buffer.from('bad')) }], 'PNG를 읽을 수 없습니다']
  ] as const) {
    await expect(importMotion(target, { files: [...files], reordered: false, smooth: true })).rejects.toThrow(message)
  }
  const metadata = JSON.stringify({ directions: [{ id: 'single', frames: [1, 2, 3].map(i => ({ file: cut(i).name, durationMs: 100 })) }] })
  await expect(importMotion(target, {
    files: [cut(1), cut(2), { name: 'set.json', bytes: bytes(Buffer.from(metadata)) }], reordered: false, smooth: true
  })).rejects.toThrow('컷 PNG가 빠졌습니다')
  expect((await openAsset(lib, target.assetId)).meta.motions).toEqual({})
})

it('부드럽게 켜면 가져온 컷의 알파와 기본 시간을 미리보기와 출력에서 보존한다', async () => {
  const { lib, target } = await character()
  const stageId = await importMotion(target, { files: [cut(1), cut(2)], reordered: false, smooth: true })
  const view = await openMotion({ ...target, stageId })
  expect(view.frames.map(row => row.durationMs)).toEqual([100, 100])
  const preview = decodePng(Buffer.from(view.frames[0].preview.split(',')[1], 'base64'))
  expect(pixelAt(preview, 2, 2)).toBe(`${DARK}40`)
  const { dir } = await writeExportBundle(lib, target.assetId)
  const sheet = decodePng(await readFile(join(dir, 'move.png')))
  expect(pixelAt(sheet, 3, 2)).toBe(`${RED}a0`)
})
