import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, outlineRule } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { finishImage } from '../../src/core/methods/pixel/finishImage'
import { blankImage, decodePng, pixelAt, setPixel } from '../../src/core/png'
import { bundleExportedAs, exportedAs, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { assetFinishView } from '../../src/core/stages/finishStep'
import { openStage, setAssetFinish } from '../../src/core/stages/state'
import { FINISH_OFF, parseFinishSettings, type FinishSettings } from '../../src/shared/finish'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const OUTLINE: FinishSettings = { ...FINISH_OFF, outline: { neighbors: 4, color: 'auto' } }

async function character() {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '생쥐', palette: [DARK, RED] })
  return { lib, assetId, png, target: { root: lib.root, assetId } }
}

describe('마무리 설정 (M14b)', () => {
  it('reads only whole settings and keeps meta.json without the field while every step is off', async () => {
    expect(() => parseFinishSettings({ outline: { neighbors: 6, color: 'auto' } })).toThrow('모서리')
    expect(() => parseFinishSettings({ shade: { light: 'left' } })).toThrow('빛 방향')
    expect(() => parseFinishSettings({ antialias: { minRun: 0 } })).toThrow('minRun')
    expect(parseFinishSettings({ outline: { neighbors: 8, color: '#14121a' } })).toEqual({ outline: { neighbors: 8, color: '#14121a' }, shade: false, antialias: false })

    const { lib, assetId, target } = await character()
    expect((await openAsset(lib, assetId)).meta.finish).toBeUndefined()
    await setAssetFinish(target, OUTLINE)
    const on = await openAsset(lib, assetId)
    expect(on.meta.finish).toEqual(OUTLINE)
    // 「마무리」 draws the outline, so the drawn picture is checked as with 「외곽선 선택」.
    expect(outlineRule(on.meta)).toBeNull()
    await setAssetFinish(target, { ...FINISH_OFF, shade: { light: 'top-left' } })
    expect(outlineRule((await openAsset(lib, assetId)).meta)).toBe('darkest')
    await setAssetFinish(target, FINISH_OFF)
    const raw = JSON.parse(await readFile(join((await openAsset(lib, assetId)).dir, 'meta.json'), 'utf8')) as Record<string, unknown>
    expect(raw).not.toHaveProperty('finish')
    await expect(setAssetFinish(target, { outline: true })).rejects.toThrow('켜기나 끄기')
  })

  it('sends the finished picture, writes the setting into export.json and says when the setting changed since', async () => {
    const { lib, assetId, png, target } = await character()
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    await setAssetFinish(target, OUTLINE)
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    expect(exportJson.finish).toEqual(OUTLINE)
    const source = decodePng(await readFile(png))
    const out = decodePng(await readFile(join(dir, '기준그림.png')))
    // The red cell gets a darker ring; the drawn cells stay as drawn.
    expect(pixelAt(out, 4, 1)).toBe(DARK)
    expect(pixelAt(out, 4, 2)).toBe(RED)
    expect(pixelAt(out, 1, 1)).toBe(pixelAt(source, 1, 1))
    expect(Buffer.from(out.data)).toEqual(Buffer.from(finishImage(source, [DARK, RED], OUTLINE).data))
    // The confirmed version is not touched.
    const confirmed = await new StageStore(await openAsset(lib, assetId), '04-touch').latestVersion()
    expect(confirmed?.version).toBe(1)

    expect((await assetFinishView(await openAsset(lib, assetId))).sent).toBeNull()
    await setAssetFinish(target, { ...OUTLINE, outline: { neighbors: 8, color: 'auto' } })
    const sent = (await assetFinishView(await openAsset(lib, assetId))).sent
    expect(sent).toContain('보낼 때 외곽선 설정이 지난번에 보낸 것과 다릅니다')
    expect(sent).toContain('보낸 것: 외곽선, 지금: 외곽선')
    await setAssetFinish(target, FINISH_OFF)
    const off = await writeExportBundle(lib, assetId)
    expect(off.exportJson).not.toHaveProperty('finish')
    const plain = decodePng(await readFile(join(off.dir, '기준그림.png')))
    expect(Buffer.from(plain.data)).toEqual(Buffer.from(source.data))
    expect((await assetFinishView(await openAsset(lib, assetId))).sent).toBeNull()
  })

  it('sends the same confirmed version again when its effect settings change', async () => {
    const { lib, assetId, png, target } = await character()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    const version = async () => (await openStage({ ...target, stageId: '04-touch' })).versions.find((v) => v.version === 1)
    expect(await version()).toMatchObject({ exported: true, exportVersion: 1 })

    await setAssetFinish(target, OUTLINE)
    expect(await version()).toMatchObject({ exported: false, exportVersion: null })
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 2 })
    const dir = join(lib.root, 'exports', assetId)
    expect(JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 2, finish: OUTLINE })
    expect(pixelAt(decodePng(await readFile(join(dir, '기준그림.png'))), 4, 1)).toBe(DARK)
    expect(await version()).toMatchObject({ exported: true, exportVersion: 2 })
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('이미 게임에 보냈습니다')

    const eight = { ...OUTLINE, outline: { neighbors: 8 as const, color: 'auto' } }
    await setAssetFinish(target, eight)
    expect(await version()).toMatchObject({ exported: false })
    await setAssetFinish(target, OUTLINE)
    expect(await version()).toMatchObject({ exported: true, exportVersion: 2 })
    await setAssetFinish(target, eight)
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 3 })
    expect(JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 3, finish: eight })

    await setAssetFinish(target, FINISH_OFF)
    expect(await version()).toMatchObject({ exported: false })
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 4 })
    expect(JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))).not.toHaveProperty('finish')
    expect(decodePng(await readFile(join(dir, '기준그림.png'))).data).toEqual(decodePng(await readFile(png)).data)
    expect((await stage.listVersions())).toEqual([1])
    expect(await version()).toMatchObject({ exported: true, exportVersion: 4 })

    await stage.commitVersion('human')
    await setAssetFinish(target, OUTLINE)
    const refreshed = new StageStore(await openAsset(lib, assetId), '04-touch')
    expect(await exportedAs(refreshed, 1)).toBe(4)
    expect(await bundleExportedAs(refreshed, 1, false)).toBe(4)
  })

  it('can resend changed settings after publication was interrupted before marking the version', async () => {
    const { lib, assetId, target } = await character()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    await expect(writeExportBundle(lib, assetId, { afterPublish: () => { throw new Error('앱이 꺼짐') } }, 1)).rejects.toThrow('앱이 꺼짐')
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('이미 게임에 보냈습니다')
    await setAssetFinish(target, OUTLINE)
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 2 })
    expect(await exportedAs(new StageStore(await openAsset(lib, assetId), '04-touch'), 1)).toBe(2)
  })

  it('finishes each cut of a sheet on its own', () => {
    const sheet = blankImage(6, 3)
    setPixel(sheet, 2, 1, RED)
    setPixel(sheet, 3, 1, RED)
    const out = finishImage(sheet, [DARK, RED], OUTLINE, { width: 3, height: 3 })
    // Each cut's red cell touches the shared edge; the ring stays inside its own cut.
    expect(pixelAt(out, 1, 1)).toBe(DARK)
    expect(pixelAt(out, 4, 1)).toBe(DARK)
    expect(pixelAt(out, 2, 1)).toBe(RED)
    expect(pixelAt(out, 3, 1)).toBe(RED)
    expect(finishImage(sheet, [DARK, RED], FINISH_OFF)).toBe(sheet)
  })

  it('applies shade and antialias to the image used for previews and export', () => {
    const colors = { '#': '#202020', f: '#cccccc' } as const
    const palette = [colors['#'], '#808080', '#a6a6a6', colors.f]
    const rows = ['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........']
    const image = blankImage(10, 6)
    for (const [y, row] of rows.entries()) for (const [x, cell] of [...row].entries()) {
      if (cell === '#' || cell === 'f') setPixel(image, x, y, colors[cell])
    }
    const settings: FinishSettings = { outline: false, shade: { light: 'top-right' }, antialias: { minRun: 2 } }
    const out = finishImage(image, palette, settings)
    expect(pixelAt(out, 3, 1)).toBe('#808080')
    expect(pixelAt(out, 3, 2)).toBe('#a6a6a6')
    expect(pixelAt(image, 3, 1)).toBe(colors['#'])
    expect(pixelAt(image, 3, 2)).toBe(colors.f)
    expect(Buffer.from(finishImage(out, palette, settings).data)).toEqual(Buffer.from(out.data))
  })
})
