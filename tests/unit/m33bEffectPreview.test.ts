import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { opaqueBox, parsePreview, previewPath, readPreview, savePreview, stageMotion, stageScene } from '../../src/core/effectPreview'
import * as fsx from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createMotion } from '../../src/core/stages/motions'
import { DEFAULT_PREVIEW } from '../../src/shared/effectStage'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const effect = { kind: 'effect' as const, effect: { frameWidth: 32, frameHeight: 32, frameCount: 4, durationMs: 80, loop: true } }

describe('M33b preview.json', () => {
  it('없으면 기본값, 저장한 값은 다시 열어도 같음', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null, settings: effect })
    const id = asset.meta.assetId
    expect(await readPreview(lib.root, id)).toEqual(DEFAULT_PREVIEW)
    const next = { ...DEFAULT_PREVIEW, characterOpacity: 0, startCut: 4, facing: 'left' as const, speed: 0.25 as const, scale: 3 as const, floor: { kind: 'light' as const }, grid: false }
    await savePreview(lib.root, id, next)
    expect(await readPreview(lib.root, id)).toEqual(next)
  })

  it('첫 쓰기가 늦어도 같은 에셋의 마지막 선택이 남고 다른 에셋은 먼저 저장할 수 있음', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null, settings: effect })
    const { asset: other } = await createKindAsset({ root: lib.root, name: '물결', request: '물결', gameId: null, settings: effect })
    const first = { ...DEFAULT_PREVIEW, facing: 'left' as const }
    const last = { ...first, startCut: 2 }
    let release!: () => void
    const slowWrite = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const startedWriting = new Promise<void>((resolve) => { started = resolve })
    const writeJson = fsx.writeJsonAtomic
    const writes = vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (path, value) => {
      if (path === previewPath(asset) && writes.mock.calls.filter(([file]) => file === path).length === 1) {
        await writeJson(path, value, { beforeRename: () => { started(); return slowWrite } })
        return
      }
      await writeJson(path, value)
    })
    const firstSave = savePreview(lib.root, asset.meta.assetId, first)
    await startedWriting
    const lastSave = savePreview(lib.root, asset.meta.assetId, last)
    try {
      await savePreview(lib.root, other.meta.assetId, DEFAULT_PREVIEW)
      expect(writes.mock.calls.filter(([path]) => path === previewPath(asset))).toHaveLength(1)
    } finally {
      release()
      await Promise.allSettled([firstSave, lastSave])
      writes.mockRestore()
    }
    await expect(Promise.all([firstSave, lastSave])).resolves.toEqual([first, last])
    await expect(readPreview(lib.root, asset.meta.assetId)).resolves.toEqual(last)
  })

  it('캐릭터 투명도 저장 칸이 없던 에셋은 캐릭터를 불투명하게 표시합니다', () => {
    expect(parsePreview({ speed: 0.5 })).toEqual({ ...DEFAULT_PREVIEW, speed: 0.5, characterOpacity: 1 })
  })

  it('틀린 칸은 기본값으로 읽음', () => {
    expect(parsePreview({ speed: 0.3, scale: 5, startCut: 0, attach: '어딘가', facing: 'up', floor: { kind: 'tileset' } })).toEqual(DEFAULT_PREVIEW)
    expect(parsePreview(null)).toEqual(DEFAULT_PREVIEW)
  })

  it('무대 장면: 동작 있는 캐릭터와 그 동작, 타일 크기 기본 32', async () => {
    const lib = await tempLibrary()
    const temp = await tempDir()
    const image = blankImage(16, 16)
    for (let y = 4; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, DARK)
    const path = join(temp, 'base.png')
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(lib, path, { name: '인형', palette: [DARK, RED] })
    const asset = await openAsset(lib, assetId)
    await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '걷기', description: '걷습니다', frameCount: 2, loop: false })
    const scene = await stageScene(lib.root)
    expect(scene.tileSize).toBe(32)
    expect(scene.characters).toEqual([{ assetId, name: '인형', motions: [{ stageId, name: '걷기' }] }])
    await expect(stageMotion(lib.root, assetId, stageId)).rejects.toThrow('「걷기」 동작에 아직 컷이 없습니다')
    // 작업본: 기준 그림 문서를 그대로 두 컷으로.
    const base = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!.document
    const doc: PixelDocument = { ...base, frames: [{ ...base.frames[0], durationMs: 120 }, { ...base.frames[0], id: 'second', durationMs: 80 }],
      layers: base.layers.map((layer) => 'cels' in layer ? { ...layer, cels: { ...layer.cels, second: layer.cels[base.frames[0].id] } } : layer) }
    await new StageStore<PixelDocument>(asset, stageId).createDraft(doc, 'human')
    const motion = await stageMotion(lib.root, assetId, stageId)
    expect(motion).toMatchObject({ width: 16, height: 16, foot: { x: 8, y: 14 }, heightCells: 10 })
    expect(motion.frames.map((f) => f.durationMs)).toEqual([120, 80])
    expect(motion.frames[0].image.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('불투명한 칸의 상자', () => {
    const image = blankImage(8, 8)
    setPixel(image, 2, 3, DARK)
    setPixel(image, 5, 6, DARK)
    expect(opaqueBox(image)).toEqual({ left: 2, top: 3, right: 5, bottom: 6 })
    expect(opaqueBox(blankImage(4, 4))).toBeNull()
  })
})
