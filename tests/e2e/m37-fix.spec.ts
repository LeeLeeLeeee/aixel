import { _electron as electron, expect, test } from '@playwright/test'
import { openStage as openStageTab } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openStage, setLayered } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

// M37 리뷰 고침: 레이어 편집 단계에서 ① 바탕(손질)이 새 판이 되면 앞 판 고르기 카드가 보이고 확정까지 감,
// ② 위쪽 줄 [되돌리기]가 잘못 지운 레이어를 살림.
const ROCK = '#6b625a'
const DARK = '#14121a'

test('레이어 편집: 바탕 새 판 뒤 앞 판을 골라 확정, [되돌리기]로 지운 레이어 살리기', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m37fix-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, shadow: false, view: 'quarter', light: null, exitFrame: false } }
    })
    const rock = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) setPixel(rock, x, y, ROCK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, [ROCK, DARK], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    // 레이어 편집 작업본(손질 v1 기준)에서 물보라를 지웁니다.
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-layers' }
    const view = await openStage(target)
    const doc = view.kindPanel!.layered!.doc
    await setLayered(target, view.draft!.documentHash, { ...doc, layers: doc.layers.filter(({ id }) => id !== 'spray') }, '물보라 지우기')

    // 바탕을 고쳐 04 손질 v2로 확정합니다.
    setPixel(rock, 14, 20, DARK)
    const draft = await touch.readDraft()
    await touch.replaceDraft(pixelDocument(80, 104, [ROCK, DARK], await asset.blobs.put(encodePng(rock), 'png')), 'human', draft.origin!, draft)
    await touch.commitVersion('human')

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
      await openStageTab(page, /^레이어 편집$/)
      await expect(page.getByTestId('layer-editor')).toBeVisible()
      await expect(page.getByTestId('layer-row-spray')).toHaveCount(0)

      // ② [되돌리기]: 마지막 편집이 레이어 고치기일 때만 켜지고, 물보라가 돌아옵니다.
      const undo = page.getByTestId('layer-editor').getByRole('button', { name: /^되돌리기 · / })
      await expect(undo).toBeEnabled()
      await expect(undo).toHaveAccessibleName('되돌리기 · 물보라 지우기')
      await undo.click()
      await expect(page.getByTestId('layer-row-spray')).toBeVisible()
      await expect(page.getByTestId('layer-editor').getByRole('button', { name: '되돌리기', exact: true })).toBeDisabled()

      // ① 앞 판 고르기 카드가 오른쪽에 보이고, 고르면 확정할 수 있습니다. 「다시 요청」 카드는 없습니다.
      await page.getByRole('toolbar', { name: '단계와 도구 값' }).getByRole('button', { name: '설정', exact: true }).click()
      const side = page.locator('.f3-side')
      await expect(side.getByRole('heading', { name: '앞 판 바뀜' })).toBeVisible()
      await expect(side.getByRole('heading', { name: '다시 요청' })).toHaveCount(0)
      await side.getByRole('button', { name: /그대로 쓰기/ }).click()
      await expect(side.getByRole('heading', { name: '앞 판 바뀜' })).toHaveCount(0)
      const confirm = page.getByRole('button', { name: '1판으로 확정', exact: true })
      await expect(confirm).toBeEnabled()
      await confirm.click()
      await expect.poll(async () => (await new StageStore(asset, '04-layers').listVersions())).toEqual([1])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
