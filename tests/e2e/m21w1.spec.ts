import { _electron as electron, expect, test } from '@playwright/test'
import { openStage } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

test('한 색 여러 장 이펙트를 확정한 뒤 보내면 안내가 뜨고 보낸 횟수는 늘지 않는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m21w1-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const gameId = 'test-game'
    await writeFile(join(libraryPaths.profiles(lib.root), `${gameId}.json`), JSON.stringify({
      schemaVersion: 1, gameId, version: 1, view: 'side', camera: 'side', tileSize: null, palette: null,
      style: null, referenceHeight: null, characters: [], items: []
    }))
    const { asset } = await createKindAsset({ root: lib.root, name: '흰 섬광', request: '섬광이 옆으로 번진다', gameId,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 100, loop: true } } })
    const image = blankImage(16, 16)
    for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) setPixel(image, x, y, '#ffffff')
    const doc = pixelDocument(16, 16, ['#ffffff'], await asset.blobs.put(encodePng(image), 'png'))
    const [layer] = doc.layers
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    layer.cels.f2 = { ...layer.cels.f1, x: 1 }
    doc.frames.push({ id: 'f2', durationMs: 100 })
    const frames = new StageStore(asset, '04-frames')
    await frames.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await frames.commitVersion('human')
    const prepared = await prepareStageRun({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '05-effect' },
      worker: { type: 'app', job: 'script', name: '마무리 검사' }, task: { kind: 'stage' }, seenDraftHash: null
    })
    const out = join(temp, 'finish-run')
    await mkdir(out)
    await acceptPixelStage(prepared, await runPixelStage(prepared, out), 'finish-run')

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '흰 섬광', exact: true }).click()
      await openStage(page, /^마무리$/)
      await page.getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole('menuitem', { name: '단계 화면으로 열기', exact: true }).click()
      const card = page.locator('.confirm-card')
      const confirm = card.getByRole('button', { name: '1판으로 확정', exact: true })
      await expect(confirm).toBeEnabled()
      await confirm.click()
      const send = card.getByRole('button', { name: '게임에 보내기', exact: true })
      const sent = page.locator('.asset-export')
      await expect(sent).toContainText('아직 안 보냄')
      await send.click()
      const dialog = page.getByRole('dialog', { name: '게임에 보내기 · 흰 섬광' })
      await expect(dialog.getByRole('heading', { name: '보내기 전 검사' })).toBeVisible()
      const issue = dialog.getByRole('listitem').filter({ hasText: '고칠 것 · 보내기를 막음' })
      await expect(issue).toBeVisible()
      await expect(issue).toContainText(
        '그림에 쓴 색이 한 가지라 게임이 이 묶음을 받지 않습니다. 색을 하나 더 써서 다시 확정한 뒤 보내 주세요.'
      )
      await expect(dialog.getByRole('button', { name: '게임에 보내기', exact: true })).toBeDisabled()
      await dialog.getByRole('button', { name: '취소', exact: true }).click()
      await expect(sent).toContainText('아직 안 보냄')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
