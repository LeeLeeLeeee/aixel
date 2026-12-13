import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_EXPORT_STAGE } from '../../src/core/methods/pixel'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { createPalette, readPaletteFile } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { AixelPalettesApi } from '../../src/shared/palettes'

test('the palette IPC makes a palette from a confirmed picture and imports and exports GPL', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-palette-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '팔레트 시험')
    const colors = ['#14121a', '#c0602e']
    const png = join(temp, '그림.png')
    const picture = blankImage(2, 1)
    colors.forEach((color, x) => setPixel(picture, x, 0, color))
    await writeFile(png, encodePng(picture))
    const { assetId } = await importPicture(lib, png, { name: '시험 그림', palette: colors })
    const asset = await openAsset(lib, assetId)
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const fromPicture = () => page.evaluate(({ root, assetId }) => {
        const api = (window as unknown as { aixelPalettes: AixelPalettesApi }).aixelPalettes
        return api.create(root, '그림 색', { assetId })
      }, { root: lib.root, assetId })

      expect(await fromPicture()).toMatchObject({ ok: false, error: expect.stringContaining('확정한 픽셀 그림') })
      await new StageStore<PixelDocument>(asset, PIXEL_EXPORT_STAGE).commitVersion('human')
      expect(await fromPicture()).toMatchObject({ ok: true, value: { version: 1, colors } })

      const source = join(temp, '가져온 색.gpl')
      const destination = join(temp, '보낸 색.gpl')
      await app.evaluate(({ dialog }, { source, destination }) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination })
      }, { source, destination })
      await writeFile(source, 'GIMP Palette\n255 0 255 Transparent\n10 20 30\n')
      const importGpl = () => page.evaluate((root) => {
        const api = (window as unknown as { aixelPalettes: AixelPalettesApi }).aixelPalettes
        return api.importFile(root)
      }, lib.root)
      expect(await importGpl()).toMatchObject({ ok: false, error: expect.stringContaining('2–256') })
      await writeFile(source, 'GIMP Palette\n10 20 30\n40 50 60\n')
      expect(await importGpl()).toMatchObject({ ok: true, value: { paletteId: '가져온-색', colors: ['#0a141e', '#28323c'] } })
      expect(await page.evaluate((root) => {
        const api = (window as unknown as { aixelPalettes: AixelPalettesApi }).aixelPalettes
        return api.exportGpl(root, '가져온-색')
      }, lib.root)).toEqual({ ok: true, value: destination })
      expect(await readPaletteFile(destination)).toEqual(['#0a141e', '#28323c'])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('the palette IPC lists healthy palettes and identifies an unreadable palette', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-palette-list-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '팔레트 시험')
    const good = await createPalette(lib, '읽을 수 있는 색')
    const broken = await createPalette(lib, '깨진 색')
    await writeFile(join(libraryPaths.palettes(lib.root), `${broken.paletteId}.json`), '{')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const result = await page.evaluate((root) => {
        const api = (window as unknown as { aixelPalettes: AixelPalettesApi }).aixelPalettes
        return api.list(root)
      }, lib.root)
      expect(result).toEqual({
        ok: true, value: [{ ...good, assetCount: 0, profiles: [], gamesUsing: {} }], unreadable: [broken.paletteId]
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
