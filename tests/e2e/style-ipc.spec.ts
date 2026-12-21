import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_EXPORT_STAGE } from '../../src/core/methods/pixel'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { recordStyleTest } from '../../src/core/styles'
import type { AixelStylesApi, StyleEdit, StyleReply } from '../../src/shared/styles'

type StyleWindow = { aixelStyles: AixelStylesApi }

function unwrap<T>(result: StyleReply<T>): T {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

test('style IPC picks, pastes and copies confirmed pictures, and preserves exact style versions and game use', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-style-ipc-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '화풍 시험')
    const root = lib.root
    const source = join(temp, '먹선.png')
    const image = blankImage(2, 1)
    setPixel(image, 0, 0, '#14121a')
    setPixel(image, 1, 0, '#c0602e')
    const bytes = encodePng(image)
    await writeFile(source, bytes)
    const { assetId } = await importPicture(lib, source, { name: '확정할 에셋', palette: ['#14121a', '#c0602e'] })
    const asset = await openAsset(lib, assetId)
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'electron')}`], env: { ...process.env, AIXEL_LIBRARY: root }
    })
    try {
      const page = await app.firstWindow()
      const draft = unwrap(await page.evaluate((root) => (window as unknown as StyleWindow).aixelStyles.createDraft(root), root))
      const target = { draftId: draft.draftId }
      await app.evaluate(({ dialog, clipboard, ClipboardItem }, { source, png }) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
        clipboard.read = async () => [new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(png)]) })]
      }, { source, png: [...bytes] })

      const intake = await page.evaluate(async ({ root, target, png }) => {
        const api = (window as unknown as StyleWindow).aixelStyles
        return {
          picked: await api.pickImages(root, target, 6),
          pasted: await api.pasteImage(root, target, Uint8Array.from(png)),
          clipboard: await api.pasteImage(root, target),
          textBytes: await api.pasteImage(root, target, Uint8Array.from([110, 111, 116])),
          choices: await api.assetImages(root)
        }
      }, { root, target, png: [...bytes] })
      const [picked] = unwrap(intake.picked)
      expect(picked).toMatchObject({ name: '먹선.png', width: 2, height: 1 })
      expect(unwrap(intake.pasted).hash).toBe(picked.hash)
      expect(unwrap(intake.clipboard).hash).toBe(picked.hash)
      expect(intake.textBytes).toEqual({ ok: false, error: '그림이 아님' })
      expect(unwrap(intake.choices)).toEqual([])
      await app.evaluate(({ clipboard, ClipboardItem }) => {
        clipboard.read = async () => [new ClipboardItem({ 'text/plain': '글자' })]
      })
      expect(await page.evaluate(({ root, target }) => (window as unknown as StyleWindow).aixelStyles.pasteImage(root, target), { root, target }))
        .toEqual({ ok: false, error: '그림이 아님' })

      const stage = new StageStore<PixelDocument>(asset, PIXEL_EXPORT_STAGE)
      await stage.commitVersion('human')
      const [choice] = unwrap(await page.evaluate((root) => (window as unknown as StyleWindow).aixelStyles.assetImages(root), root))
      expect(choice).toMatchObject({ name: '확정할 에셋', version: { assetId, version: 1 } })
      const copied = unwrap(await page.evaluate(({ root, target, choice }) =>
        (window as unknown as StyleWindow).aixelStyles.copyAssetImage(root, target, choice.version), { root, target, choice }))
      expect(copied).toMatchObject({ name: '확정할 에셋', width: 2, height: 1 })
      const edit: StyleEdit = {
        name: '먹선', description: '짙은 선', representativeImages: [picked, copied], paletteRef: null,
        pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: true }
      }
      for (let i = 0; i < 21; i++) await recordStyleTest(lib, target, {
        subject: `대상 ${i}`, version: null, image: copied, edit, quickFit: { state: 'failed', error: '격자 없음' }
      })

      const published = await page.evaluate(async ({ root, draft, edit }) => {
        const api = (window as unknown as StyleWindow).aixelStyles
        const { draftId } = draft
        const savedDraft = await api.saveDraft(root, { ...draft, fields: edit, representativeImages: edit.representativeImages })
        if (!savedDraft.ok) throw new Error(savedDraft.error)
        const staleDraft = await api.publishDraft(root, draftId, edit, draft.revision)
        const first = await api.publishDraft(root, draftId, edit, savedDraft.value.revision)
        if (!first.ok) throw new Error(first.error)
        const { styleId } = first.value
        const second = await api.save(root, styleId, 1, { ...edit, name: '새 먹선' })
        return { savedDraft, staleDraft, first, second, draftList: await api.listDrafts(root), tests: await api.tests(root, { styleId }),
          archived: await api.read(root, styleId, 1), readImage: await api.readImage(root, { styleId }, edit.representativeImages[0]),
          stale: await api.save(root, styleId, 1, edit) }
      }, { root, draft, edit })
      const { styleId } = unwrap(published.first)
      expect(published.savedDraft).toMatchObject({ ok: true, value: { draftId: styleId } })
      expect(published.staleDraft).toMatchObject({ ok: false, error: expect.stringContaining('초안이 바뀌었습니다') })
      expect(unwrap(published.archived)).toEqual(unwrap(published.first))
      expect(unwrap(published.second)).toMatchObject({ styleId, version: 2, name: '새 먹선' })
      expect(published.stale).toMatchObject({ ok: false, error: expect.stringContaining('판이 바뀌었습니다') })
      expect(unwrap(published.readImage)).toEqual(`data:image/png;base64,${bytes.toString('base64')}`)
      expect(unwrap(published.draftList)).toEqual([])
      const history = unwrap(published.tests)
      expect(history).toHaveLength(20)
      expect(history[0].number).toBe(2)
      expect(history[19]).toMatchObject({ number: 21, version: null, quickFit: { state: 'failed' } })
      const gameId = 'game-a'
      const styleRef = { styleId, version: 1 }
      await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name: '종탑', version: 1, view: 'side', tileSize: null, palette: null, style: '예전 설명',
        styleRef, referenceHeight: null, characters: [], items: []
      })
      const gameUse = await page.evaluate(async ({ root, styleId, gameId }) => {
        const api = (window as unknown as StyleWindow).aixelStyles
        return { style: await api.gameStyle(root, gameId), remove: await api.remove(root, styleId), list: await api.list(root) }
      }, { root, styleId, gameId })
      expect(unwrap(gameUse.style)).toEqual(styleRef)
      expect(unwrap(gameUse.remove)).toMatchObject({ deleted: false, profiles: [{ gameId, version: 1 }] })
      expect(unwrap(gameUse.list).styles).toMatchObject([{ styleId, version: 2, latestTest: { number: 21 } }])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
