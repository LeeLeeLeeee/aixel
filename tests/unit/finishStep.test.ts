import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset, outlineRule } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { finishImage } from '../../src/core/methods/pixel/finishImage'
import { blankImage, decodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { assetFinishView } from '../../src/core/stages/finishStep'
import { setAssetFinish } from '../../src/core/stages/state'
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
    expect((await assetFinishView(await openAsset(lib, assetId))).sent).toContain('보낸 판: 외곽선, 지금: 외곽선')
    await setAssetFinish(target, FINISH_OFF)
    const off = await writeExportBundle(lib, assetId)
    expect(off.exportJson).not.toHaveProperty('finish')
    const plain = decodePng(await readFile(join(off.dir, '기준그림.png')))
    expect(Buffer.from(plain.data)).toEqual(Buffer.from(source.data))
    expect((await assetFinishView(await openAsset(lib, assetId))).sent).toBeNull()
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
})
